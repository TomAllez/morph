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
} as const
