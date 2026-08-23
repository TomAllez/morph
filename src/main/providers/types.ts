import type { ZodRawShape } from 'zod'
import type { ProviderName } from '../../shared/provider.ts'

/**
 * The agent boundary, as a provider sees it (DESIGN §11).
 *
 * One interface, implemented per backend. Everything above this line — the
 * conversation agent and the panel builder — declares a system prompt, a closed
 * list of tools, and a continuation token, and gets back a stream of events it
 * can render. Nothing above it knows whether a turn was a subprocess speaking
 * MCP or an HTTPS request in a loop.
 *
 * What the interface has to carry is fixed by what Claude Code already
 * demanded: streaming, tool dispatch, cancellation, and resuming a session.
 * Those were the right requirements to design against — the second provider
 * satisfies an interface rather than discovering one.
 */

/**
 * A tool the agent may call, declared once.
 *
 * The schema is a zod shape because that is what both consumers can use: the
 * Claude SDK takes the shape directly, and a plain chat API takes the JSON
 * Schema derived from it. Two hand-written copies of one signature would drift
 * the way I1 says they always do.
 */
export interface AgentTool {
  readonly name: string
  readonly description: string
  readonly parameters: ZodRawShape
  /**
   * Runs the tool. Rejects only on a bug; anything the agent could correct —
   * a name it guessed, a rejected write — comes back as `isError` text, so the
   * turn continues and the agent can try again (I7).
   */
  run(args: Record<string, unknown>): Promise<ToolResult>
}

export interface ToolResult {
  readonly text: string
  readonly isError?: boolean
}

/**
 * Where a turn picks up from. Opaque to callers, who persist it verbatim and
 * hand it back — a session id for one provider, a message history for another.
 *
 * It carries its provider's name so a thread written by one backend is not fed
 * to another: switching provider starts a new conversation rather than a
 * confusing one.
 */
export type AgentThread =
  | { readonly provider: 'claude-code'; readonly sessionId: string }
  /**
   * The two keyless-of-session providers both carry their own history, and the
   * shapes are *not* interchangeable — Anthropic turns are block arrays that
   * include thinking, Mistral turns are role/content records. Each is opaque to
   * everything above `providers/`, and `threadFor` is what keeps one from being
   * handed to the other.
   */
  | { readonly provider: 'claude-api'; readonly messages: readonly unknown[] }
  | { readonly provider: 'mistral'; readonly messages: readonly unknown[] }

export function threadFor<Name extends AgentThread['provider']>(
  provider: Name,
  thread: AgentThread | null,
): Extract<AgentThread, { provider: Name }> | null {
  return thread !== null && thread.provider === provider
    ? (thread as Extract<AgentThread, { provider: Name }>)
    : null
}

export interface AgentRequest {
  /** The project. Everything the agent can read is inside it. */
  readonly cwd: string
  readonly system: string
  readonly prompt: string
  readonly tools: readonly AgentTool[]
  /**
   * Give the agent read-only access to the project — the equivalent of Read,
   * Glob and Grep. How that is provided is the provider's business: Claude Code
   * has its own, and a plain chat API is handed ours.
   */
  readonly readProject: boolean
  readonly thread: AgentThread | null
  readonly signal: AbortSignal
  /** A stop, not a budget: a loop that has not finished by here is stuck. */
  readonly maxTurns?: number
}

/**
 * What a turn emits as it runs. Deliberately smaller than any provider's own
 * message stream: the shell needs text as it arrives, and the builder needs to
 * show that something is happening. Neither needs the protocol.
 */
export type AgentRunEvent =
  /** A new block of prose begins. Two blocks either side of a tool call run together without it. */
  | { readonly type: 'text-start' }
  | { readonly type: 'text'; readonly delta: string }
  | { readonly type: 'tool'; readonly name: string; readonly args: unknown }
  /** A tool call the agent got wrong. Kept because a loop on one is invisible otherwise. */
  | { readonly type: 'tool-error'; readonly text: string }

export interface AgentOutcome {
  /** Everything the agent said, joined. */
  readonly text: string
  /** Where to resume from next time, or null if this provider cannot. */
  readonly thread: AgentThread | null
}

export interface AgentProvider {
  readonly name: ProviderName
  /**
   * Why this provider cannot run right now, in words, or null if it can. A
   * missing key is a normal state with an obvious remedy, and saying so beats
   * an authentication error from three layers down (I7).
   */
  unavailable(): string | null
  run(request: AgentRequest, emit: (event: AgentRunEvent) => void): Promise<AgentOutcome>
}
