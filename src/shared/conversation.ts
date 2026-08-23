import type { ProviderName } from './provider'

/**
 * Who a line is from. `event` is neither party speaking: it is something that
 * was *done* to the panel — a hand edit, a rollback — recorded so the account
 * of a co-authored file is one account rather than your half of it (DESIGN
 * §21). Kept to acts that change what the panel *is*; what it is currently
 * showing belongs to `log.jsonl`.
 */
export type MessageRole = 'user' | 'assistant' | 'event'

export interface StoredMessage {
  readonly id: string
  readonly role: MessageRole
  readonly text: string
  /** ISO timestamp, assigned when the message is created. */
  readonly at: string
  /**
   * Which backend produced this reply, recorded at the moment it was written.
   *
   * Stamped per message rather than read from the preference, because the
   * preference is a *current* fact and a transcript is a historical one:
   * switching provider halfway through a conversation must not relabel what the
   * other one already said. Absent on anything a person typed, and on threads
   * written before provenance was kept — an unlabelled reply is old, not
   * anonymous, and simply shows no mark.
   */
  readonly by?: ProviderName
}

export const CONVERSATION_CHANNELS = {
  load: 'conversation:load',
  append: 'conversation:append',
  startNew: 'conversation:start-new',
} as const

/** What moving the old thread aside actually did. */
export interface RotatedConversation {
  /** Absolute path the old thread was moved to, or null if there was none. */
  readonly archived: string | null
  readonly messages: number
}
