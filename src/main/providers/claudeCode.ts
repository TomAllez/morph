import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk'
import type {
  AgentOutcome,
  AgentProvider,
  AgentRequest,
  AgentRunEvent,
  AgentThread,
  AgentTool,
} from './types.ts'
import { threadFor } from './types.ts'

/**
 * The Claude Code provider (DESIGN §11).
 *
 * Everything Claude-specific is confined to this file: it hands the SDK our
 * tools as an in-process MCP server, consumes its message stream, and emits our
 * events. It is also the provider with the most given to it — Read, Glob and
 * Grep arrive already confined to the working directory, and a conversation
 * resumes from a session id the SDK keeps, which restores the real context
 * rather than a replay of it.
 *
 * One query per turn rather than a long-lived streaming session: a much simpler
 * lifecycle to cancel and to reason about.
 */

/** The server name is part of every tool id the SDK reports: `mcp__layers__x`. */
const SERVER = 'layers'

/** The built-ins we lean on when the caller wants the project readable. */
const PROJECT_TOOLS = ['Read', 'Glob', 'Grep']

function streamEvent(message: unknown): Record<string, unknown> | null {
  if (typeof message !== 'object' || message === null) return null
  const outer = message as { type?: unknown; event?: unknown }
  if (outer.type !== 'stream_event' || typeof outer.event !== 'object' || outer.event === null) {
    return null
  }
  return outer.event as Record<string, unknown>
}

function textDelta(message: unknown): string | null {
  const event = streamEvent(message)
  if (event === null || event['type'] !== 'content_block_delta') return null
  const delta = event['delta'] as { type?: unknown; text?: unknown } | undefined
  if (delta?.type !== 'text_delta' || typeof delta.text !== 'string') return null
  return delta.text
}

/**
 * True when a *new* text block begins. A turn that speaks, calls a tool, then
 * speaks again produces two separate text blocks; without a break between them
 * the two sentences run together mid-word.
 */
function startsTextBlock(message: unknown): boolean {
  const event = streamEvent(message)
  if (event === null || event['type'] !== 'content_block_start') return false
  const block = event['content_block'] as { type?: unknown } | undefined
  return block?.type === 'text'
}

function sessionIdOf(message: unknown): string | null {
  if (typeof message !== 'object' || message === null) return null
  const id = (message as { session_id?: unknown }).session_id
  return typeof id === 'string' ? id : null
}

function blocksOf(message: unknown): Record<string, unknown>[] {
  const content = (message as { message?: { content?: unknown } }).message?.content
  if (!Array.isArray(content)) return []
  return content.filter(
    (block): block is Record<string, unknown> => typeof block === 'object' && block !== null,
  )
}

function resultText(block: Record<string, unknown>): string {
  const content = block['content']
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) =>
      typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string'
        ? String((part as { text: string }).text)
        : '',
    )
    .join(' ')
}

/** The SDK wants a controller; callers hold a signal. */
function toController(signal: AbortSignal): AbortController {
  const controller = new AbortController()
  if (signal.aborted) controller.abort()
  else signal.addEventListener('abort', () => controller.abort(), { once: true })
  return controller
}

/** Our tools, as the SDK's MCP server wants them. */
function mcpServer(tools: readonly AgentTool[]): ReturnType<typeof createSdkMcpServer> {
  return createSdkMcpServer({
    name: SERVER,
    version: '1.0.0',
    tools: tools.map((declared) =>
      tool(declared.name, declared.description, declared.parameters, async (args: unknown) => {
        const result = await declared.run(args as Record<string, unknown>)
        return {
          content: [{ type: 'text' as const, text: result.text }],
          ...(result.isError === true ? { isError: true } : {}),
        }
      }),
    ),
  })
}

export function claudeCodeProvider(model: string): AgentProvider {
  return {
    name: 'claude-code',

    // The SDK finds its own credentials — a subscription, a key in the
    // environment, whatever the user's Claude Code is already configured with.
    // There is nothing for Layers to check that would not be a worse guess.
    unavailable: () => null,

    run: async (
      request: AgentRequest,
      emit: (event: AgentRunEvent) => void,
    ): Promise<AgentOutcome> => {
      const resumed = threadFor('claude-code', request.thread)
      let sessionId = resumed === null ? null : resumed.sessionId
      let text = ''

      const stream = query({
        prompt: request.prompt,
        options: {
          cwd: request.cwd,
          systemPrompt: request.system,
          mcpServers: { [SERVER]: mcpServer(request.tools) },
          // `tools` removes everything else; `allowedTools` only auto-approves.
          // Both are needed: the first for the boundary, the second so nothing
          // stops to ask a question no one can answer.
          tools: request.readProject ? PROJECT_TOOLS : [],
          allowedTools: [
            ...(request.readProject ? PROJECT_TOOLS : []),
            ...request.tools.map((declared) => `mcp__${SERVER}__${declared.name}`),
          ],
          // Nothing can prompt — there is no permission UI — so a promptable
          // mode would hang the turn. The boundary is allowedTools above.
          permissionMode: 'bypassPermissions',
          // Do not inherit the user's personal Claude Code configuration.
          // Without strictMcpConfig their connectors leak in, and the agent
          // starts talking about calendars and mail accounts that have nothing
          // to do with Layers.
          settingSources: [],
          strictMcpConfig: true,
          includePartialMessages: true,
          abortController: toController(request.signal),
          ...(model === '' ? {} : { model }),
          ...(request.maxTurns === undefined ? {} : { maxTurns: request.maxTurns }),
          ...(sessionId === null ? {} : { resume: sessionId }),
        },
      })

      for await (const message of stream) {
        sessionId = sessionIdOf(message) ?? sessionId

        if (startsTextBlock(message)) emit({ type: 'text-start' })
        const delta = textDelta(message)
        if (delta !== null) {
          text += delta
          emit({ type: 'text', delta })
        }

        const type = (message as { type?: unknown }).type
        // Tool calls are read from the completed assistant message rather than
        // assembled from deltas: the input arrives whole, and partial JSON is
        // not worth reconstructing for a progress line. Text blocks here are
        // skipped — they already arrived above, and would double.
        if (type === 'assistant') {
          for (const block of blocksOf(message)) {
            if (block['type'] === 'tool_use' && typeof block['name'] === 'string') {
              // The MCP prefix is plumbing; the bare name is what it was told.
              emit({
                type: 'tool',
                name: block['name'].replace(/^mcp__[^_]+__/, ''),
                args: block['input'],
              })
            }
          }
        }
        if (type === 'user') {
          for (const block of blocksOf(message)) {
            if (block['type'] === 'tool_result' && block['is_error'] === true) {
              emit({ type: 'tool-error', text: resultText(block) })
            }
          }
        }
      }

      const thread: AgentThread | null =
        sessionId === null ? null : { provider: 'claude-code', sessionId }
      return { text, thread }
    },
  }
}
