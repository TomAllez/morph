/**
 * The agent boundary (DESIGN §9).
 *
 * These events are ours, not any provider's. Claude Code is the first
 * implementation, but nothing above this line knows that — a second backend is
 * a matter of emitting the same four events, which is most of what
 * "model-agnostic" costs.
 */
export type AgentEvent =
  | { readonly type: 'started'; readonly turnId: string }
  | { readonly type: 'text'; readonly turnId: string; readonly delta: string }
  | { readonly type: 'done'; readonly turnId: string; readonly text: string }
  | { readonly type: 'error'; readonly turnId: string; readonly message: string }

export const AGENT_CHANNELS = {
  send: 'agent:send',
  cancel: 'agent:cancel',
  event: 'agent:event',
} as const
