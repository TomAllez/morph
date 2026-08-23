import { DEFAULT_PACING, mistralProvider, trimHistory } from '../src/main/providers/mistral.ts'
import { defineTool } from '../src/main/providers/tool.ts'
import type { AgentRunEvent, AgentThread } from '../src/main/providers/types.ts'
import { z } from 'zod'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

/* ------------------------------------------------------------- the API -- */

/**
 * A stand-in for the endpoint. Each entry is one round's worth of SSE frames,
 * handed out in order, and every request body is kept — what the loop *sends*
 * on the second round is most of what there is to get wrong.
 */
interface Round {
  readonly frames: readonly unknown[]
  readonly status?: number
  readonly retryAfter?: string
}

let requests: Record<string, unknown>[] = []

function serve(rounds: readonly Round[]): void {
  let round = 0
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    requests.push(JSON.parse(init.body) as Record<string, unknown>)
    const current = rounds[Math.min(round++, rounds.length - 1)]!
    if (current.status !== undefined && current.status !== 200) {
      return {
        ok: false,
        status: current.status,
        statusText: 'Too Many Requests',
        text: async () => 'slow down',
        headers: { get: (name: string) => (name === 'retry-after' ? (current.retryAfter ?? null) : null) },
        body: null,
      }
    }
    const encoder = new TextEncoder()
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      body: (async function* () {
        for (const frame of current.frames) {
          yield encoder.encode(`data: ${JSON.stringify(frame)}\n\n`)
        }
        yield encoder.encode('data: [DONE]\n\n')
      })(),
    }
  }) as unknown as typeof fetch

  requests = []
}

const say = (text: string): unknown => ({ choices: [{ delta: { content: text } }] })
const callTool = (name: string, args: string, id = 'abc123'): unknown => ({
  choices: [
    { delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] } },
  ],
})
const stop = (reason: string): unknown => ({ choices: [{ delta: {}, finish_reason: reason }] })

/** Narrowed rather than cast: a thread that carries history has `messages`. */
const messagesOf = (thread: AgentThread | null): readonly unknown[] =>
  thread !== null && 'messages' in thread ? thread.messages : []

/** Paced to nothing: the spacing itself is tested on its own, below. */
const FAST = { minIntervalMs: 0, maxAttempts: 5, backoffMs: 1 }

const run = async (
  prompt: string,
  tools: Parameters<ReturnType<typeof mistralProvider>['run']>[0]['tools'],
  thread: AgentThread | null = null,
  pacing = FAST,
): Promise<{ text: string; thread: AgentThread | null; events: AgentRunEvent[] }> => {
  const events: AgentRunEvent[] = []
  const outcome = await mistralProvider('mistral-large-latest', 'key', pacing).run(
    {
      cwd: process.cwd(),
      system: 'be brief',
      prompt,
      tools,
      // Off, so a test asserts on the tools it declared and not on ours.
      readProject: false,
      thread,
      signal: new AbortController().signal,
    },
    (event) => events.push(event),
  )
  return { ...outcome, events }
}

/* ---------------------------------------------------------- plain reply -- */

serve([{ frames: [say('Hel'), say('lo.'), stop('stop')] }])
{
  const { text, events, thread } = await run('hi', [])
  check('deltas are joined into the answer', text, 'Hello.')
  // Streaming is the point: the shell shows the sentence forming, so the
  // deltas have to arrive as events rather than only at the end.
  check('and arrive as they stream', events, [
    { type: 'text-start' },
    { type: 'text', delta: 'Hel' },
    { type: 'text', delta: 'lo.' },
  ])
  check('one round is one request', requests.length, 1)
  check('the system prompt leads the messages', (requests[0]?.['messages'] as { role: string }[])[0], {
    role: 'system',
    content: 'be brief',
  })
  // No session exists to resume, so the thread *is* the history — that is the
  // whole difference from the Claude Code provider (DESIGN §11).
  check('the thread carries the conversation back', thread, {
    provider: 'mistral',
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Hello.' },
    ],
  })
}

/* ------------------------------------------------------------ tool call -- */

const calls: string[] = []
const build = defineTool(
  'create_panel',
  'Create a panel.',
  { title: z.string() },
  async ({ title }) => {
    calls.push(title)
    return { text: `Panel "${title}" created.` }
  },
)

serve([
  { frames: [callTool('create_panel', '{"title":"Sales"}'), stop('tool_calls')] },
  { frames: [say('Made it.'), stop('stop')] },
])
{
  const { text, events, thread } = await run('build me a table', [build])
  check('the tool actually ran', calls, ['Sales'])
  check('the loop goes round again after a tool call', requests.length, 2)
  check('and the answer is what came after it', text, 'Made it.')
  check('the call is reported as it happens', events[0], {
    type: 'tool',
    name: 'create_panel',
    args: { title: 'Sales' },
  })

  // The shape the API demands: the assistant turn keeps its tool_calls, and the
  // result comes back as a `tool` message quoting the id. Getting this wrong is
  // a 400 that reads like a model failure.
  const sent = (requests[1]?.['messages'] ?? []) as Record<string, unknown>[]
  check('the assistant turn keeps its call', sent[2]?.['tool_calls'], [
    { id: 'abc123', type: 'function', function: { name: 'create_panel', arguments: '{"title":"Sales"}' } },
  ])
  check('the result answers that id', sent[3], {
    role: 'tool',
    name: 'create_panel',
    tool_call_id: 'abc123',
    content: 'Panel "Sales" created.',
  })
  check('the tools go up with the request', (requests[0]?.['tools'] as { function: { name: string } }[])[0]?.function.name, 'create_panel')
  check('the whole exchange is in the thread', messagesOf(thread).length, 4)
}

/* ------------------------------------------------- what the model gets wrong -- */

serve([
  { frames: [callTool('no_such_tool', '{}'), stop('tool_calls')] },
  { frames: [say('Sorry.'), stop('stop')] },
])
{
  const { events } = await run('do something', [build])
  const failure = events.find((event) => event.type === 'tool-error')
  // Named rather than ignored: a model that invented a tool can pick a real one
  // if it is told which exist (I7).
  check('an invented tool comes back as a correctable error', failure?.type, 'tool-error')
  check('and the message lists what there is', (failure as { text: string }).text.includes('create_panel'), true)
  check('the turn continues rather than failing', requests.length, 2)
}

serve([
  { frames: [callTool('create_panel', '{"title":'), stop('tool_calls')] },
  { frames: [say('Retrying.'), stop('stop')] },
])
{
  const { events } = await run('build', [build])
  const failure = events.find((event) => event.type === 'tool-error')
  check('truncated arguments are reported, not thrown', failure?.type, 'tool-error')
}

serve([
  { frames: [callTool('create_panel', '{"title":42}'), stop('tool_calls')] },
  { frames: [say('Retrying.'), stop('stop')] },
])
{
  const { events } = await run('build', [build])
  const failure = events.find((event) => event.type === 'tool-error')
  // The MCP server validates for the other provider; here nothing does unless
  // the tool itself parses. Same tool, same refusal, either way.
  check('a wrongly typed argument is refused', failure?.type, 'tool-error')
}

/* ------------------------------------------------------- streamed pieces -- */

serve([
  {
    frames: [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'zz', function: { name: 'create_panel', arguments: '{"tit' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'le":"Split"}' } }] } }] },
      stop('tool_calls'),
    ],
  },
  { frames: [say('Done.'), stop('stop')] },
])
{
  calls.length = 0
  await run('build', [build])
  // Arguments arrive as JSON in fragments. Assembled wrong, this is a parse
  // error on a call the model made perfectly well.
  check('arguments split across frames are reassembled', calls, ['Split'])
}

/* ------------------------------------------------------------- failures -- */

serve([{ frames: [], status: 500 }])
{
  let message = ''
  await run('hi', []).catch((error: unknown) => {
    message = error instanceof Error ? error.message : String(error)
  })
  check('a refused request says what came back', message.startsWith('Mistral refused the request (500'), true)
  check('and includes the body', message.includes('slow down'), true)
  check('a server error is retried before it is reported', requests.length, FAST.maxAttempts)
}

serve([{ frames: [], status: 429 }])
{
  const events: AgentRunEvent[] = []
  let message = ''
  await mistralProvider('mistral-large-latest', 'key', FAST)
    .run(
      { cwd: process.cwd(), system: 's', prompt: 'hi', tools: [], readProject: false, thread: null, signal: new AbortController().signal },
      (event) => events.push(event),
    )
    .catch((error: unknown) => {
      message = error instanceof Error ? error.message : String(error)
    })
  // A rate limit that survived every retry is a different problem from a
  // rejected request, and the remedy is a person's — so it says so instead of
  // printing the provider's JSON at someone (I7).
  check('an exhausted rate limit is reported as one', message.startsWith('Mistral is rate-limiting this key'), true)
  check('and says how many times it tried', message.includes(String(FAST.maxAttempts)), true)
  // A build that goes quiet for ten seconds looks exactly like a stalled one.
  check('each retry is announced while it waits', events.filter((event) => event.type === 'tool-error').length, FAST.maxAttempts - 1)
}

serve([{ frames: [], status: 429, retryAfter: '0' }, { frames: [say('Hi.'), stop('stop')] }])
{
  const { text, events } = await run('hi', [])
  check('a rate limit that lets up is recovered from', text, 'Hi.')
  check('and it took a second attempt to get there', requests.length, 2)
  // The server saying "wait 0" beats anything we would have guessed, so this
  // comes back immediately rather than sitting out a backoff.
  check('the wait is announced once', events.filter((event) => event.type === 'tool-error').length, 1)
}

// The failure that started this: a tool round trip is milliseconds, so rounds
// go out back to back and the loop rate-limits itself before the model does
// anything wrong. Spacing is global — a build and a chat share one quota.
serve([
  { frames: [callTool('create_panel', '{"title":"A"}'), stop('tool_calls')] },
  { frames: [say('Done.'), stop('stop')] },
])
{
  const startedAt = Date.now()
  await run('build', [build], null, { minIntervalMs: 120, maxAttempts: 5, backoffMs: 1 })
  const elapsed = Date.now() - startedAt
  check('two rounds are spaced by the interval', elapsed >= 120, true)
  check('and are not spaced by more than they need', elapsed < 400, true)
}

check('the shipped pacing stays under a request a second', DEFAULT_PACING.minIntervalMs >= 1000, true)

check(
  'no key is a stated reason, not an authentication failure later',
  mistralProvider('mistral-large-latest', null).unavailable(),
  'No Mistral API key. Add one in Settings, or set MISTRAL_API_KEY.',
)
check('a key means it can run', mistralProvider('mistral-large-latest', 'k').unavailable(), null)

/* -------------------------------------------------------------- trimming -- */

{
  const history = [
    { role: 'user' as const, content: 'first' },
    { role: 'assistant' as const, content: 'x'.repeat(300) },
    { role: 'user' as const, content: 'second' },
    { role: 'assistant' as const, content: 'ok' },
  ]
  check('history under budget is untouched', trimHistory(history, 100_000).length, 4)
  // Dropping from the front must not leave a `tool` message or an assistant
  // turn at the head — the API rejects a history that starts mid-exchange.
  const trimmed = trimHistory(history, 120)
  check('a trimmed history starts on a user turn', trimmed[0]?.role, 'user')
  check('and keeps the most recent', trimmed[trimmed.length - 1]?.content, 'ok')
}

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
