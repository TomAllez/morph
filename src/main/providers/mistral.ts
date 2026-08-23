import { parameterSchema } from './tool.ts'
import { projectFileTools } from './projectFiles.ts'
import type {
  AgentOutcome,
  AgentProvider,
  AgentRequest,
  AgentRunEvent,
  AgentTool,
} from './types.ts'
import { threadFor } from './types.ts'

/**
 * The Mistral provider (DESIGN §11).
 *
 * Where Claude Code hands over an agent, this hands over a model: chat
 * completions, tools as JSON Schema, and one HTTPS request per round. The
 * agentic loop — call, dispatch the tools it asked for, feed the results back,
 * go again — is written here, because that is precisely the part the other
 * provider does for us and this one does not.
 *
 * Three consequences worth naming, because they are the whole difference:
 *
 * - There is no session to resume. The thread *is* the message history, kept by
 *   the caller and handed back, so continuity costs context rather than a
 *   pointer.
 * - There are no file tools. `projectFileTools` supplies Read, Glob and Grep
 *   under the same names, so the system prompt above stays true either way.
 * - Nothing stops on its own. The loop is bounded by `maxTurns` and by the
 *   caller's signal, and a model that keeps calling tools forever hits the cap
 *   rather than the rate limit.
 */

const ENDPOINT = 'https://api.mistral.ai/v1/chat/completions'

/** A loop that has not finished by here is not going to. */
const DEFAULT_MAX_TURNS = 24

/**
 * How much history goes back up. Old turns are dropped from the front rather
 * than summarised: a summary of a build conversation is a guess about what
 * mattered, and dropping is at least honest about being lossy.
 */
const HISTORY_BUDGET = 400_000

/* -------------------------------------------------------------- messages -- */

interface ToolCall {
  readonly id: string
  readonly type: 'function'
  readonly function: { readonly name: string; readonly arguments: string }
}

type Message =
  | { readonly role: 'system' | 'user'; readonly content: string }
  | { readonly role: 'assistant'; readonly content: string; readonly tool_calls?: ToolCall[] }
  | {
      readonly role: 'tool'
      readonly name: string
      readonly tool_call_id: string
      readonly content: string
    }

/** A resumed thread is data from disk, so it is checked rather than trusted. */
function asMessages(values: readonly unknown[]): Message[] {
  return values.filter((value): value is Message => {
    if (typeof value !== 'object' || value === null) return false
    const role = (value as { role?: unknown }).role
    return role === 'user' || role === 'assistant' || role === 'tool'
  })
}

/**
 * Trim history to the budget, from the oldest end.
 *
 * A `tool` message only means anything after the assistant message that asked
 * for it, so the trim keeps dropping until the history starts on a `user` turn.
 * Cutting in the middle of a tool exchange produces a request the API rejects
 * outright — a failure that would look like a model problem and is not.
 */
export function trimHistory(messages: readonly Message[], budget = HISTORY_BUDGET): Message[] {
  let kept = [...messages]
  const size = (): number => kept.reduce((total, message) => total + JSON.stringify(message).length, 0)
  while (kept.length > 0 && size() > budget) kept.shift()
  while (kept.length > 0 && kept[0]?.role !== 'user') kept.shift()
  return kept
}

/* ------------------------------------------------------------- streaming -- */

/** What one round of the loop produced. */
interface Round {
  readonly content: string
  readonly toolCalls: readonly ToolCall[]
  readonly finish: string | null
}

/** Assembled across deltas: name and arguments both arrive in pieces. */
interface PartialCall {
  id: string
  name: string
  arguments: string
}

function deltaText(delta: Record<string, unknown>): string {
  const content = delta['content']
  if (typeof content === 'string') return content
  // Newer responses can send content as typed chunks rather than a string.
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string'
          ? String((part as { text: string }).text)
          : '',
      )
      .join('')
  }
  return ''
}

function collectToolCalls(delta: Record<string, unknown>, into: Map<number, PartialCall>): void {
  const calls = delta['tool_calls']
  if (!Array.isArray(calls)) return
  calls.forEach((raw, position) => {
    if (typeof raw !== 'object' || raw === null) return
    const record = raw as { index?: unknown; id?: unknown; function?: unknown }
    const index = typeof record.index === 'number' ? record.index : position
    const existing = into.get(index) ?? { id: '', name: '', arguments: '' }
    if (typeof record.id === 'string' && record.id !== '') existing.id = record.id
    if (typeof record.function === 'object' && record.function !== null) {
      const fn = record.function as { name?: unknown; arguments?: unknown }
      if (typeof fn.name === 'string' && fn.name !== '') existing.name = fn.name
      // Arguments stream as a JSON string in fragments, so this appends.
      if (typeof fn.arguments === 'string') existing.arguments += fn.arguments
    }
    into.set(index, existing)
  })
}

/** Which failures are worth trying again, and which are just the answer. */
function retryable(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504
}

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

/* ---------------------------------------------------------------- pacing -- */

/**
 * How hard this provider is allowed to push.
 *
 * An agent loop is not a conversation with pauses in it: a tool round trip is
 * milliseconds of local work, so rounds go out back to back and a build can
 * fire five requests in half a second. Mistral's smaller tiers allow about one
 * a second, which means the first thing the loop does on a real key is
 * rate-limit itself — the failure is self-inflicted, and no amount of retrying
 * fixes a caller that is going too fast.
 *
 * So requests are spaced, globally rather than per turn: a build and a chat
 * message are two loops against one quota, and pacing each of them separately
 * would just halve the interval.
 */
export interface Pacing {
  /** Minimum gap between requests, across every turn in the app. */
  readonly minIntervalMs: number
  /** How many times one request may be retried before the failure stands. */
  readonly maxAttempts: number
  /** First backoff; each further attempt doubles it. */
  readonly backoffMs: number
}

export const DEFAULT_PACING: Pacing = { minIntervalMs: 1100, maxAttempts: 5, backoffMs: 1500 }

/** The earliest moment the next request may go out. Module-level on purpose. */
let nextSlot = 0

async function takeSlot(minIntervalMs: number, signal: AbortSignal): Promise<void> {
  if (minIntervalMs <= 0) return
  const now = Date.now()
  const at = Math.max(now, nextSlot)
  // Claimed before waiting, so two loops queue behind each other rather than
  // both deciding the coast is clear and leaving together.
  nextSlot = at + minIntervalMs
  if (at > now) await pause(at - now, signal)
}

/**
 * How long to wait after a refusal. `Retry-After` is the server saying it, so
 * it wins over anything we would have guessed — capped, because a minute-long
 * hold is worth reporting rather than sitting through.
 */
function retryDelay(response: Response, attempt: number, pacing: Pacing): number {
  const header = response.headers?.get?.('retry-after')
  const seconds = header === null || header === undefined ? NaN : Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000)
  // Jittered: two loops that hit the same limit should not come back together.
  return pacing.backoffMs * 2 ** attempt * (1 + Math.random() * 0.25)
}

/* ------------------------------------------------------------------ loop -- */

export function mistralProvider(
  model: string,
  apiKey: string | null,
  pacing: Pacing = DEFAULT_PACING,
): AgentProvider {
  async function round(
    messages: readonly Message[],
    tools: readonly AgentTool[],
    signal: AbortSignal,
    emit: (event: AgentRunEvent) => void,
  ): Promise<Round> {
    const body = JSON.stringify({
      model,
      messages,
      stream: true,
      ...(tools.length === 0
        ? {}
        : {
            tool_choice: 'auto',
            tools: tools.map((declared) => ({
              type: 'function',
              function: {
                name: declared.name,
                description: declared.description,
                parameters: parameterSchema(declared),
              },
            })),
          }),
    })

    let response: Response | null = null
    for (let attempt = 0; ; attempt++) {
      await takeSlot(pacing.minIntervalMs, signal)
      if (signal.aborted) throw new Error('aborted')

      response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey ?? ''}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body,
        signal,
      })
      if (response.ok) break

      const last = attempt + 1 >= pacing.maxAttempts
      if (last || !retryable(response.status)) {
        const detail = (await response.text().catch(() => '')).slice(0, 500)
        // A rate limit that survived every retry is a different problem from a
        // rejected request, and the remedy is a person's, not the agent's (I7).
        throw new Error(
          response.status === 429
            ? `Mistral is rate-limiting this key: still refusing after ${String(attempt + 1)} attempts. Wait a minute, or use a key with a higher limit.`
            : `Mistral refused the request (${String(response.status)} ${response.statusText})${detail === '' ? '' : `: ${detail}`}`,
        )
      }

      const delay = retryDelay(response, attempt, pacing)
      // Said out loud: a build that goes quiet for ten seconds should say why,
      // rather than looking like the stall it is indistinguishable from.
      emit({
        type: 'tool-error',
        text: `Mistral returned ${String(response.status)} — retrying in ${(delay / 1000).toFixed(1)}s.`,
      })
      await pause(delay, signal)
      if (signal.aborted) throw new Error('aborted')
    }

    if (response.body === null) throw new Error('Mistral returned no body.')

    let content = ''
    let finish: string | null = null
    let opened = false
    const partial = new Map<number, PartialCall>()
    const decoder = new TextDecoder()
    let buffer = ''

    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      // SSE frames are separated by a blank line, but every frame Mistral sends
      // is a single `data:` line, so splitting on newlines is enough and does
      // not need the frame boundary.
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (payload === '' || payload === '[DONE]') continue
        let parsed: unknown
        try {
          parsed = JSON.parse(payload)
        } catch {
          continue
        }
        const choice = (parsed as { choices?: unknown[] }).choices?.[0]
        if (typeof choice !== 'object' || choice === null) continue
        const record = choice as { delta?: unknown; finish_reason?: unknown }
        if (typeof record.finish_reason === 'string') finish = record.finish_reason
        if (typeof record.delta !== 'object' || record.delta === null) continue
        const delta = record.delta as Record<string, unknown>

        const text = deltaText(delta)
        if (text !== '') {
          if (!opened) {
            emit({ type: 'text-start' })
            opened = true
          }
          content += text
          emit({ type: 'text', delta: text })
        }
        collectToolCalls(delta, partial)
      }
    }

    const toolCalls: ToolCall[] = [...partial.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, call]) => call.name !== '')
      .map(([index, call]) => ({
        id: call.id === '' ? `call_${String(index)}` : call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: call.arguments === '' ? '{}' : call.arguments },
      }))

    return { content, toolCalls, finish }
  }

  return {
    name: 'mistral',

    unavailable: () =>
      apiKey === null || apiKey === ''
        ? 'No Mistral API key. Add one in Settings, or set MISTRAL_API_KEY.'
        : null,

    run: async (
      request: AgentRequest,
      emit: (event: AgentRunEvent) => void,
    ): Promise<AgentOutcome> => {
      const resumed = threadFor('mistral', request.thread)
      const history: Message[] = resumed === null ? [] : asMessages(resumed.messages)

      // The project tools are ours here — the model has none of its own — and
      // they go *after* the caller's, so the tools this turn is actually about
      // are the ones it reads first.
      const tools: readonly AgentTool[] = [
        ...request.tools,
        ...(request.readProject ? projectFileTools(request.cwd) : []),
      ]
      const byName = new Map(tools.map((declared) => [declared.name, declared]))

      const conversation: Message[] = [
        ...trimHistory(history),
        { role: 'user', content: request.prompt },
      ]
      let text = ''
      const limit = request.maxTurns ?? DEFAULT_MAX_TURNS

      for (let turn = 0; turn < limit; turn++) {
        if (request.signal.aborted) break

        const { content, toolCalls } = await round(
          [{ role: 'system', content: request.system }, ...conversation],
          tools,
          request.signal,
          emit,
        )
        if (content !== '') text += (text === '' ? '' : '\n\n') + content

        conversation.push({
          role: 'assistant',
          content,
          ...(toolCalls.length === 0 ? {} : { tool_calls: [...toolCalls] }),
        })

        if (toolCalls.length === 0) break

        for (const call of toolCalls) {
          let args: Record<string, unknown> = {}
          let parseFailure: string | null = null
          try {
            const parsed: unknown = JSON.parse(call.function.arguments)
            if (typeof parsed === 'object' && parsed !== null) args = parsed as Record<string, unknown>
          } catch (error) {
            parseFailure = `Arguments were not valid JSON: ${error instanceof Error ? error.message : String(error)}`
          }
          emit({ type: 'tool', name: call.function.name, args })

          const declared = byName.get(call.function.name)
          const result =
            parseFailure !== null
              ? { text: parseFailure, isError: true }
              : declared === undefined
                ? {
                    // Named rather than silently ignored: a model that invented
                    // a tool can pick a real one if it is told which exist (I7).
                    text: `No tool named "${call.function.name}". Available: ${[...byName.keys()].join(', ')}.`,
                    isError: true,
                  }
                : await declared.run(args).catch((error: unknown) => ({
                    text: error instanceof Error ? error.message : String(error),
                    isError: true,
                  }))

          if (result.isError === true) emit({ type: 'tool-error', text: result.text })
          conversation.push({
            role: 'tool',
            name: call.function.name,
            tool_call_id: call.id,
            content: result.text,
          })
        }
      }

      return { text, thread: { provider: 'mistral', messages: trimHistory(conversation) } }
    },
  }
}
