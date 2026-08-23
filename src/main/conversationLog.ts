import type { MessageRole, StoredMessage } from '../shared/conversation'
import { isProviderName } from '../shared/provider.ts'

/**
 * Parsing the JSONL thread. Free of Electron imports so the rules are testable
 * without a window.
 */

function isRole(value: unknown): value is MessageRole {
  return value === 'user' || value === 'assistant' || value === 'event'
}

export function asMessage(value: unknown): StoredMessage | null {
  if (typeof value !== 'object' || value === null) return null
  const { id, role, text, at, by } = value as Record<string, unknown>
  if (typeof id !== 'string' || typeof text !== 'string' || typeof at !== 'string') return null
  if (!isRole(role)) return null
  // Provenance is dropped rather than rejected when it is not a name we know: a
  // thread written by a build that had a third provider still reads, it just
  // shows no mark against those replies.
  return isProviderName(by) ? { id, role, text, at, by } : { id, role, text, at }
}

/**
 * JSONL: appending is one write with no read-modify-write, so a crash costs at
 * most the line being written. Unparseable lines are skipped rather than fatal —
 * a truncated tail must not lose the whole history.
 *
 * Ids are unique by construction, so a repeated id means the same message was
 * appended twice. Keeping the first is a repair, not a workaround: a thread
 * written by an earlier build with a double-append bug still reads correctly.
 */
export function parseConversation(raw: string): StoredMessage[] {
  const messages: StoredMessage[] = []
  const seen = new Set<string>()

  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    let parsed: StoredMessage | null = null
    try {
      parsed = asMessage(JSON.parse(line))
    } catch {
      continue
    }
    if (parsed === null || seen.has(parsed.id)) continue
    seen.add(parsed.id)
    messages.push(parsed)
  }

  return messages
}
