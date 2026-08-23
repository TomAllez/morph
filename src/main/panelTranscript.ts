import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
// Extension-qualified because the headless tests import this module directly.
import { parseConversation } from './conversationLog.ts'
import type { StoredMessage } from '../shared/conversation.ts'
import type { BuildStep } from '../shared/panel.ts'
import type { AgentThread } from './providers/types.ts'

/**
 * A panel's own build conversation (DESIGN §6).
 *
 * Three things are kept, and they do different jobs:
 *
 * - `transcript.jsonl` is what *you* read: the instructions given and what came
 *   back, so "why does it look like this" has an answer.
 * - `steps.jsonl` is what the builder *did* on the way there — the same lines
 *   the panel showed while it worked, so a reload does not erase the account of
 *   a build you were reading.
 * - `session.json` holds the builder's thread, which is what the *agent*
 *   resumes. That matters: resuming restores the real working context — the
 *   files it read, what it already tried — rather than replaying a summary of
 *   it.
 *
 * What a thread *is* belongs to the provider (DESIGN §11): Claude Code stores a
 * session id and keeps the context itself, a chat API stores the messages
 * because nobody else will. Neither is inspected here — this file writes JSON
 * and hands it back.
 */

const TRANSCRIPT = 'transcript.jsonl'
const SESSION = 'session.json'
const STEPS = 'steps.jsonl'

/**
 * A build emits a step per tool call and per block of prose. Enough of them to
 * read back what happened, and a cap so a builder that loops does not write a
 * megabyte of it — announced, as every cap in here is.
 */
export const MAX_STEPS = 400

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

/* ----------------------------------------------------------------- steps -- */

/**
 * What the builder did, kept (DESIGN §8).
 *
 * These used to be ephemeral: streamed to the panel while the build ran and
 * held nowhere else, on the grounds that a live view of the work is not a
 * record of it. That was wrong in the one case that matters — the account of a
 * build that *failed* is exactly what you want to read afterwards, and it
 * vanished on the next reload, leaving two bubbles saying an instruction went in
 * and an error came out.
 *
 * One run's worth. The file is truncated when a build starts, because the chat
 * only ever shows the current build and a growing pile of old ones would be a
 * different feature with a different design.
 */
export async function beginSteps(panelDir: string): Promise<void> {
  try {
    await writeFile(join(panelDir, STEPS), '', 'utf8')
  } catch {
    /* A build that cannot record itself is still a build. */
  }
}

export async function appendStep(panelDir: string, step: BuildStep): Promise<void> {
  try {
    await appendFile(join(panelDir, STEPS), `${JSON.stringify(step)}\n`, 'utf8')
  } catch {
    /* As above: never fail a build over its own bookkeeping. */
  }
}

const KINDS = new Set(['start', 'text', 'tool', 'error', 'done'])

export async function readSteps(panelDir: string): Promise<BuildStep[]> {
  try {
    const contents = await readFile(join(panelDir, STEPS), 'utf8')
    const steps: BuildStep[] = []
    for (const line of contents.split('\n')) {
      if (line.trim() === '') continue
      try {
        const parsed: unknown = JSON.parse(line)
        if (typeof parsed !== 'object' || parsed === null) continue
        const record = parsed as { at?: unknown; kind?: unknown; text?: unknown }
        if (typeof record.at !== 'number' || typeof record.text !== 'string') continue
        if (!KINDS.has(record.kind as string)) continue
        steps.push({ at: record.at, kind: record.kind as BuildStep['kind'], text: record.text })
      } catch {
        // A line half-written when the app went down. The rest is still good,
        // which is the whole reason this is one JSON object per line.
        continue
      }
    }
    return steps
  } catch {
    return []
  }
}

export async function readThread(panelDir: string): Promise<AgentThread | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(panelDir, SESSION), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as { provider?: unknown; sessionId?: unknown; messages?: unknown }

    // Written before providers existed: a bare session id is Claude Code's.
    // Read rather than migrated, so a panel built last week still revises.
    if (record.provider === undefined && typeof record.sessionId === 'string') {
      return record.sessionId === '' ? null : { provider: 'claude-code', sessionId: record.sessionId }
    }
    if (record.provider === 'claude-code' && typeof record.sessionId === 'string') {
      return { provider: 'claude-code', sessionId: record.sessionId }
    }
    if (record.provider === 'mistral' && Array.isArray(record.messages)) {
      return { provider: 'mistral', messages: record.messages as readonly unknown[] }
    }
    if (record.provider === 'claude-api' && Array.isArray(record.messages)) {
      return { provider: 'claude-api', messages: record.messages as readonly unknown[] }
    }
    return null
  } catch {
    return null
  }
}

export async function writeThread(panelDir: string, thread: AgentThread): Promise<void> {
  try {
    await writeFile(join(panelDir, SESSION), `${JSON.stringify(thread, null, 2)}\n`, 'utf8')
  } catch {
    /* Losing it costs continuity on the next revision, not the panel. */
  }
}
