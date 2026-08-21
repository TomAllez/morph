export type MessageRole = 'user' | 'assistant'

export interface StoredMessage {
  readonly id: string
  readonly role: MessageRole
  readonly text: string
  /** ISO timestamp, assigned when the message is created. */
  readonly at: string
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
