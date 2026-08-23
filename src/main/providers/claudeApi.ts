import Anthropic from '@anthropic-ai/sdk'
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
 * The Claude API provider (DESIGN §11).
 *
 * The third backend, and the one that shows what the seam is actually for: it
 * is the same *model family* as `claude-code` reached a completely different
 * way. Claude Code hands over an agent — loop, file tools, session, all of it.
 * The Messages API hands over a model, so this file owns the loop and borrows
 * `projectFileTools` for Read/Glob/Grep, exactly as the Mistral provider does.
 *
 * It uses the official SDK rather than raw HTTP, which is not a style
 * preference: the SDK does the SSE parsing, the retry-with-backoff on 429 and
 * 5xx (including `retry-after`), and the block accumulation this file would
 * otherwise reimplement — the same work the Mistral provider *does*
 * reimplement, because there is no Mistral SDK in this project to lean on.
 *
 * One rule here has no analogue in the Mistral provider and is easy to break:
 * **assistant turns are stored exactly as they came back.** Thinking is on by
 * default on this model, thinking blocks must be replayed unchanged on the next
 * turn, and their text is not returned — so a thread that rebuilt assistant
 * turns from the text it displayed would be quietly dropping blocks the API
 * requires. The thread holds the SDK's own message objects, unedited.
 */

/**
 * Streaming, with room for a whole panel file.
 *
 * `max_tokens` caps thinking *and* visible output together, so a budget sized
 * to the answer alone truncates mid-write once the model starts thinking. This
 * is the streaming-request figure; a non-streaming call would have to stay an
 * order of magnitude lower to clear the HTTP timeout, which is most of why
 * every turn here streams.
 */
const MAX_TOKENS = 64_000

/** A loop that has not finished by here is not going to. */
const DEFAULT_MAX_TURNS = 24

/** A resumed thread is data from disk, so it is checked rather than trusted. */
function asMessages(values: readonly unknown[]): Anthropic.MessageParam[] {
  return values.filter((value): value is Anthropic.MessageParam => {
    if (typeof value !== 'object' || value === null) return false
    const role = (value as { role?: unknown }).role
    return role === 'user' || role === 'assistant'
  })
}

function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n\n')
}

/**
 * Why a turn stopped, in words, when it stopped for a reason the caller has to
 * act on. `null` means the turn ended normally.
 */
function refusalReason(message: Anthropic.Message): string | null {
  if (message.stop_reason !== 'refusal') return null
  // `stop_details` is populated only on a refusal and can still be null, so it
  // is read defensively and never branched on (I7 wants a reason, not a crash).
  const details = (message as { stop_details?: { category?: unknown } }).stop_details
  const category = typeof details?.category === 'string' ? details.category : null
  return category === null
    ? 'Claude declined this request.'
    : `Claude declined this request (${category}).`
}

export function claudeApiProvider(
  model: string,
  apiKey: string | null,
  baseURL?: string,
): AgentProvider {
  return {
    name: 'claude-api',

    unavailable: () =>
      apiKey === null || apiKey === ''
        ? 'No Anthropic API key. Add one in Settings, or set ANTHROPIC_API_KEY.'
        : null,

    run: async (
      request: AgentRequest,
      emit: (event: AgentRunEvent) => void,
    ): Promise<AgentOutcome> => {
      const client = new Anthropic({
        apiKey: apiKey ?? '',
        ...(baseURL === undefined ? {} : { baseURL }),
      })

      const resumed = threadFor('claude-api', request.thread)
      const conversation: Anthropic.MessageParam[] = [
        ...(resumed === null ? [] : asMessages(resumed.messages)),
        { role: 'user', content: request.prompt },
      ]

      // Ours first, then the project's, for the same reason as the other
      // keyless provider: the tools this turn is about should read first.
      const tools: readonly AgentTool[] = [
        ...request.tools,
        ...(request.readProject ? projectFileTools(request.cwd) : []),
      ]
      const byName = new Map(tools.map((declared) => [declared.name, declared]))
      const declarations: Anthropic.Tool[] = tools.map((declared) => ({
        name: declared.name,
        description: declared.description,
        input_schema: parameterSchema(declared) as Anthropic.Tool.InputSchema,
      }))

      let text = ''
      const limit = request.maxTurns ?? DEFAULT_MAX_TURNS

      for (let turn = 0; turn < limit; turn++) {
        if (request.signal.aborted) break

        const stream = client.messages.stream(
          {
            model,
            max_tokens: MAX_TOKENS,
            system: request.system,
            messages: conversation,
            ...(declarations.length === 0 ? {} : { tools: declarations }),
          },
          { signal: request.signal },
        )

        for await (const event of stream) {
          if (event.type === 'content_block_start' && event.content_block.type === 'text') {
            emit({ type: 'text-start' })
          }
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            emit({ type: 'text', delta: event.delta.text })
          }
        }

        const message = await stream.finalMessage()

        // Verbatim, including thinking blocks whose text is never returned:
        // the API requires them replayed unedited on the next turn.
        conversation.push({ role: 'assistant', content: message.content })

        const refused = refusalReason(message)
        if (refused !== null) throw new Error(refused)

        const spoken = textOf(message)
        if (spoken !== '') text += (text === '' ? '' : '\n\n') + spoken

        if (message.stop_reason === 'max_tokens') {
          // Said out loud rather than returned as a short answer: a build that
          // ran out of budget mid-file looks exactly like one that wrote a
          // broken file, and only one of those is worth retrying.
          emit({
            type: 'tool-error',
            text: `The reply hit the ${String(MAX_TOKENS)}-token output limit and stopped early.`,
          })
          break
        }

        const calls = message.content.filter(
          (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
        )

        if (calls.length === 0) {
          // A server-side tool ran long enough to pause the turn; re-sending
          // resumes it. Nothing is appended — the assistant turn above is the
          // whole of what the server needs to pick up from.
          if (message.stop_reason === 'pause_turn') continue
          break
        }

        const results: Anthropic.ToolResultBlockParam[] = []
        for (const call of calls) {
          const args = (typeof call.input === 'object' && call.input !== null
            ? call.input
            : {}) as Record<string, unknown>
          emit({ type: 'tool', name: call.name, args })

          const declared = byName.get(call.name)
          const result =
            declared === undefined
              ? {
                  // Named rather than ignored, so a model that invented a tool
                  // can pick a real one on its next turn (I7).
                  text: `No tool named "${call.name}". Available: ${[...byName.keys()].join(', ')}.`,
                  isError: true,
                }
              : await declared.run(args).catch((error: unknown) => ({
                  text: error instanceof Error ? error.message : String(error),
                  isError: true,
                }))

          if (result.isError === true) emit({ type: 'tool-error', text: result.text })
          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: result.text,
            ...(result.isError === true ? { is_error: true } : {}),
          })
        }

        // Every result in one user message. Splitting them across several is
        // accepted and then quietly teaches the model to stop asking for tools
        // in parallel, which is a slow build nobody can account for.
        conversation.push({ role: 'user', content: results })
      }

      return { text, thread: { provider: 'claude-api', messages: conversation } }
    },
  }
}
