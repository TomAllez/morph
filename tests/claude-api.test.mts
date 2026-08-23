import { claudeApiProvider } from '../src/main/providers/claudeApi.ts'
import { defineTool } from '../src/main/providers/tool.ts'
import type { AgentRunEvent, AgentThread } from '../src/main/providers/types.ts'
import { createServer, type Server } from 'node:http'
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

/* --------------------------------------------------------------- the API -- */

/**
 * A local server speaking the Messages API's SSE format.
 *
 * Deliberately not a stubbed SDK: the whole reason this provider uses the
 * official client is that it does the SSE parsing and block accumulation, and
 * a test that mocked that away would be testing the part we did not write.
 * Every assertion below therefore runs through real HTTP and the real client.
 */
const frames = {
  start: () => ({
    type: 'message_start',
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  }),
  thinking: (index: number, text: string) => [
    { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: text } },
    { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig-abc' } },
    { type: 'content_block_stop', index },
  ],
  text: (index: number, ...pieces: string[]) => [
    { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
    ...pieces.map((piece) => ({
      type: 'content_block_delta',
      index,
      delta: { type: 'text_delta', text: piece },
    })),
    { type: 'content_block_stop', index },
  ],
  toolUse: (index: number, id: string, name: string, ...json: string[]) => [
    { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } },
    ...json.map((partial_json) => ({
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json },
    })),
    { type: 'content_block_stop', index },
  ],
  end: (stop_reason: string) => [
    { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 20 } },
    { type: 'message_stop' },
  ],
}

interface Turn {
  readonly blocks: readonly unknown[]
  readonly stop: string
  /** Populated on a refusal, the way the API populates it. */
  readonly category?: string
}

let requests: Record<string, unknown>[] = []
let server: Server | null = null
let baseURL = ''

function serve(turns: readonly Turn[]): void {
  let turn = 0
  requests = []
  server!.removeAllListeners('request')
  server!.on('request', (request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString()))
    request.on('end', () => {
      requests.push(JSON.parse(body) as Record<string, unknown>)
      const current = turns[Math.min(turn++, turns.length - 1)]!
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (frame: Record<string, unknown>): void => {
        response.write(`event: ${String(frame['type'])}\ndata: ${JSON.stringify(frame)}\n\n`)
      }
      send(frames.start())
      for (const block of current.blocks) send(block as Record<string, unknown>)
      const [delta, stop] = frames.end(current.stop)
      // A refusal carries its category *inside* the message_delta's `delta`,
      // beside stop_reason — not at the top level of the frame. Putting it a
      // level up is silently ignored, which is how this fixture was wrong
      // first: the category vanished and the provider looked at fault.
      const frame = delta as { delta: Record<string, unknown> }
      send(
        current.category === undefined
          ? (delta as Record<string, unknown>)
          : {
              ...(delta as Record<string, unknown>),
              delta: { ...frame.delta, stop_details: { type: 'refusal', category: current.category } },
            },
      )
      send(stop as Record<string, unknown>)
      response.end()
    })
  })
}

await new Promise<void>((resolve) => {
  server = createServer()
  server.listen(0, '127.0.0.1', () => {
    const address = server!.address()
    baseURL = `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`
    resolve()
  })
})

/** Narrowed rather than cast: a thread that carries history has `messages`. */
const messagesOf = (thread: AgentThread | null): readonly unknown[] =>
  thread !== null && 'messages' in thread ? thread.messages : []

const run = async (
  prompt: string,
  tools: Parameters<ReturnType<typeof claudeApiProvider>['run']>[0]['tools'],
  thread: AgentThread | null = null,
): Promise<{ text: string; thread: AgentThread | null; events: AgentRunEvent[] }> => {
  const events: AgentRunEvent[] = []
  const outcome = await claudeApiProvider('claude-opus-5', 'test-key', baseURL).run(
    {
      cwd: process.cwd(),
      system: 'be brief',
      prompt,
      tools,
      readProject: false,
      thread,
      signal: new AbortController().signal,
    },
    (event) => events.push(event),
  )
  return { ...outcome, events }
}

/* ---------------------------------------------------------- plain reply -- */

serve([{ blocks: [...frames.text(0, 'Hel', 'lo.')], stop: 'end_turn' }])
{
  const { text, events, thread } = await run('hi', [])
  check('deltas are joined into the answer', text, 'Hello.')
  check('and arrive as they stream', events, [
    { type: 'text-start' },
    { type: 'text', delta: 'Hel' },
    { type: 'text', delta: 'lo.' },
  ])
  check('one round is one request', requests.length, 1)
  check('the system prompt travels beside the messages, not in them', requests[0]?.['system'], 'be brief')
  check('the request streams', requests[0]?.['stream'], true)
  check('the model is the one configured', requests[0]?.['model'], 'claude-opus-5')
  check(
    'the thread carries the conversation back',
    messagesOf(thread),
    [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'Hello.' }] },
    ],
  )
}

/* -------------------------------------------------- thinking is replayed -- */

serve([
  { blocks: [...frames.thinking(0, 'weighing it up'), ...frames.text(1, 'Done.')], stop: 'end_turn' },
  { blocks: [...frames.text(0, 'Again.')], stop: 'end_turn' },
])
{
  const first = await run('think about it', [])
  // The rule with no analogue in the other providers: thinking blocks come
  // back with the assistant turn and must be replayed unedited. A thread that
  // stored only the text it displayed would drop them silently.
  check('the assistant turn keeps its thinking block', (messagesOf(first.thread) as { content: unknown }[])[1]?.content, [
    { type: 'thinking', thinking: 'weighing it up', signature: 'sig-abc' },
    { type: 'text', text: 'Done.' },
  ])
  check('and thinking is not mistaken for the answer', first.text, 'Done.')

  await run('and again', [], first.thread)
  const replayed = (requests[1]?.['messages'] ?? []) as { role: string; content: unknown }[]
  check('a resumed turn sends the thinking block back unchanged', replayed[1]?.content, [
    { type: 'thinking', thinking: 'weighing it up', signature: 'sig-abc' },
    { type: 'text', text: 'Done.' },
  ])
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
  {
    blocks: [
      ...frames.text(0, 'Making it.'),
      // Arguments arrive as JSON in fragments; the client reassembles them.
      ...frames.toolUse(1, 'toolu_1', 'create_panel', '{"title":', '"Sales"}'),
    ],
    stop: 'tool_use',
  },
  { blocks: [...frames.text(0, 'Made it.')], stop: 'end_turn' },
])
{
  calls.length = 0
  const { text, events, thread } = await run('build me a table', [build])
  check('the tool actually ran, with reassembled arguments', calls, ['Sales'])
  check('the loop goes round again after a tool call', requests.length, 2)
  check('both halves of the answer are kept', text, 'Making it.\n\nMade it.')
  check('the call is reported as it happens', events.find((event) => event.type === 'tool'), {
    type: 'tool',
    name: 'create_panel',
    args: { title: 'Sales' },
  })

  const sent = (requests[1]?.['messages'] ?? []) as { role: string; content: unknown }[]
  // The shape the API demands: results go back as tool_result blocks quoting
  // the tool_use id, in a single user turn.
  check('the result answers the call by id', sent[2], {
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'Panel "Sales" created.' },
    ],
  })
  check('the tools go up with the request', (requests[0]?.['tools'] as { name: string }[])[0]?.name, 'create_panel')
  check(
    'and carry a JSON Schema the model can fill',
    (requests[0]?.['tools'] as { input_schema: unknown }[])[0]?.input_schema,
    { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
  )
  check('the whole exchange is in the thread', messagesOf(thread).length, 4)
}

/* -------------------------------------------- parallel calls, one answer -- */

serve([
  {
    blocks: [
      ...frames.toolUse(0, 'toolu_a', 'create_panel', '{"title":"A"}'),
      ...frames.toolUse(1, 'toolu_b', 'create_panel', '{"title":"B"}'),
    ],
    stop: 'tool_use',
  },
  { blocks: [...frames.text(0, 'Both made.')], stop: 'end_turn' },
])
{
  calls.length = 0
  await run('build two', [build])
  check('both calls run', calls, ['A', 'B'])
  const sent = (requests[1]?.['messages'] ?? []) as { role: string; content: unknown[] }[]
  // Splitting these across two user messages is accepted and then quietly
  // teaches the model to stop asking for tools in parallel.
  check('and answer in one user turn', sent[2]?.content.length, 2)
  check('the messages are user, assistant, user', sent.map((message) => message.role), [
    'user',
    'assistant',
    'user',
  ])
}

/* ------------------------------------------- what the model gets wrong -- */

serve([
  { blocks: [...frames.toolUse(0, 'toolu_x', 'no_such_tool', '{}')], stop: 'tool_use' },
  { blocks: [...frames.text(0, 'Sorry.')], stop: 'end_turn' },
])
{
  const { events } = await run('do something', [build])
  const failure = events.find((event) => event.type === 'tool-error')
  check('an invented tool comes back as a correctable error', failure?.type, 'tool-error')
  check('and the message lists what there is', (failure as { text: string }).text.includes('create_panel'), true)
  const sent = (requests[1]?.['messages'] ?? []) as { content: { is_error?: boolean }[] }[]
  check('the refusal is flagged on the result block', sent[2]?.content[0]?.is_error, true)
  check('the turn continues rather than failing', requests.length, 2)
}

/* ----------------------------------------------------- how a turn stops -- */

serve([{ blocks: [], stop: 'refusal', category: 'cyber' }])
{
  let message = ''
  await run('something declined', []).catch((error: unknown) => {
    message = error instanceof Error ? error.message : String(error)
  })
  // Checked before the content is read: a refusal is a 200 with nothing in it,
  // so code that trusted `content` would report an empty success.
  check('a refusal is surfaced as one', message, 'Claude declined this request (cyber).')
}

serve([{ blocks: [...frames.text(0, 'Half an ans')], stop: 'max_tokens' }])
{
  const { text, events } = await run('write something long', [])
  check('a truncated reply keeps what arrived', text, 'Half an ans')
  // A build that ran out of budget mid-file looks exactly like one that wrote
  // a broken file, and only one of those is worth retrying.
  check(
    'and says it was cut off',
    events.some((event) => event.type === 'tool-error' && event.text.includes('output limit')),
    true,
  )
}

serve([
  { blocks: [...frames.text(0, 'Working.')], stop: 'pause_turn' },
  { blocks: [...frames.text(0, 'Finished.')], stop: 'end_turn' },
])
{
  const { text } = await run('long server-side work', [])
  check('a paused turn is resumed rather than treated as the end', text, 'Working.\n\nFinished.')
  check('by re-sending, with nothing appended', requests.length, 2)
}

/* -------------------------------------------------------------- absence -- */

check(
  'no key is a stated reason, not an authentication failure later',
  claudeApiProvider('claude-opus-5', null).unavailable(),
  'No Anthropic API key. Add one in Settings, or set ANTHROPIC_API_KEY.',
)
check('a key means it can run', claudeApiProvider('claude-opus-5', 'k').unavailable(), null)

await new Promise<void>((resolve) => server!.close(() => resolve()))
console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
