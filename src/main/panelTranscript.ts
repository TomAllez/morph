import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseConversation } from './conversationLog'
import type { StoredMessage } from '../shared/conversation'

/**
 * A panel's own build conversation (DESIGN §6).
 *
 * Two things are kept, and they do different jobs:
 *
 * - `transcript.jsonl` is what *you* read: the instructions given and what came
 *   back, so "why does it look like this" has an answer.
 * - `session.json` holds the builder's session id, which is what the *agent*
 *   resumes. That matters: resuming the session restores the real working
 *   context — the files it read, what it already tried — rather than replaying
 *   a summary of it.
 */

const TRANSCRIPT = 'transcript.jsonl'
const SESSION = 'session.json'

export async function readTranscript(panelDir: string): Promise<StoredMessage[]> {
  try {
    return parseConversation(await readFile(join(panelDir, TRANSCRIPT), 'utf8'))
  } catch {
    return []
  }
}

export async function appendTranscript(panelDir: string, message: StoredMessage): Promise<void> {
  try {
    await appendFile(join(panelDir, TRANSCRIPT), `${JSON.stringify(message)}\n`, 'utf8')
  } catch {
    /* A panel that works but did not record why still works. */
  }
}

export async function readSessionId(panelDir: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(panelDir, SESSION), 'utf8'))
    const id = (parsed as { sessionId?: unknown }).sessionId
    return typeof id === 'string' && id !== '' ? id : null
  } catch {
    return null
  }
}

export async function writeSessionId(panelDir: string, sessionId: string): Promise<void> {
  try {
    await writeFile(join(panelDir, SESSION), `${JSON.stringify({ sessionId }, null, 2)}\n`, 'utf8')
  } catch {
    /* Losing it costs continuity on the next revision, not the panel. */
  }
}
