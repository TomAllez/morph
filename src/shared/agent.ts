import type { ProviderName } from './provider'

/**
 * The agent boundary (DESIGN §9).
 *
 * These events are ours, not any provider's. Nothing above this line knows
 * *how* a backend answered — the shell renders the same four events whether the
 * turn was a Claude Code session or a chat API in a loop (DESIGN §11).
 *
 * It is told *which* one answered, and only that: a name, on the events that
 * begin and end a turn. The shell needs it to attribute the reply, and the
 * honest source is the turn itself rather than the preference — a preference
 * read at render time answers "who would reply now", which is a different
 * question and gives the wrong answer for every earlier message.
 */
export type AgentEvent =
  | { readonly type: 'started'; readonly turnId: string; readonly provider: ProviderName }
  | { readonly type: 'text'; readonly turnId: string; readonly delta: string }
  /**
   * Something the agent *did*, rather than said — a line written to memory
   * (DESIGN §20). It rides the turn's own stream because that is what makes it
   * visible where the act happened: memory that accrues silently is memory you
   * discover by being confused about the agent's behaviour three weeks later,
   * with no thread to pull (I11).
   */
  | { readonly type: 'note'; readonly turnId: string; readonly text: string }
  | {
      readonly type: 'done'
      readonly turnId: string
      readonly text: string
      readonly provider: ProviderName
    }
  | {
      readonly type: 'error'
      readonly turnId: string
      readonly message: string
      readonly provider: ProviderName
    }

export const AGENT_CHANNELS = {
  send: 'agent:send',
  cancel: 'agent:cancel',
  event: 'agent:event',
} as const
