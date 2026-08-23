import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { StoredMessage } from '../shared/conversation.ts'
import { appendTranscript, readTranscript } from './panelTranscript.ts'

/**
 * Who last wrote a panel's source, and what to tell the builder about it
 * (DESIGN §21).
 *
 * A panel is the one artifact in this workspace that two people write. You edit
 * `panel.jsx` by hand and it hot-reloads; the builder resumes its session
 * believing the last version on disk is the one *it* wrote, revises the file it
 * remembers, and silently discards your work. That is the failure the per-panel
 * transcript exists to prevent, arriving through the one door the transcript
 * did not watch.
 *
 * **Detected by comparison, not by observation.** The obvious implementation
 * hooks the file watcher, and it is wrong in the case that matters most: the
 * app is usually closed when someone opens a panel in their editor. So what is
 * recorded is a fingerprint of exactly what the builder wrote, and the question
 * "did this change under me" is asked against the file on disk at the moment it
 * has consequences. That catches an edit made last week with the app shut, and
 * it cannot mistake the builder's own write for someone else's.
 */

const SOURCE = 'panel.jsx'
const AUTHORED = 'authored.json'

interface Authored {
  readonly sha: string
  readonly lines: number
}

export function fingerprint(source: string): Authored {
  return {
    sha: createHash('sha256').update(source).digest('hex'),
    lines: source.split('\n').length,
  }
}

/**
 * Record what the builder just wrote.
 *
 * Called *before* the file itself, deliberately: the watcher can fire between
 * the two writes, and a fingerprint that lags the file it describes reads as a
 * hand edit by whoever looks next.
 */
export async function recordAuthored(panelDir: string, source: string): Promise<void> {
  try {
    await writeFile(join(panelDir, AUTHORED), `${JSON.stringify(fingerprint(source))}\n`, 'utf8')
  } catch {
    /* A build that works but cannot say so still works — and the cost of
       losing this is one spurious "changed outside the builder", which is a
       false alarm rather than a lost edit. */
  }
}

async function readAuthored(panelDir: string): Promise<Authored | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(panelDir, AUTHORED), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as { sha?: unknown; lines?: unknown }
    if (typeof record.sha !== 'string' || typeof record.lines !== 'number') return null
    return { sha: record.sha, lines: record.lines }
  } catch {
    return null
  }
}

/** What changed, in the one line a builder and a person both need. */
export function describeChange(before: Authored, after: Authored): string {
  return before.lines === after.lines
    ? `panel.jsx changed outside the builder — ${String(after.lines)} lines, edited in place.`
    : `panel.jsx changed outside the builder — ${String(before.lines)} lines became ${String(after.lines)}.`
}

/**
 * Notice a write the builder did not make, and record it once.
 *
 * Returns the line that was recorded, or null when the file on disk is still
 * the one the builder wrote. "Outside the builder" rather than "by hand"
 * because the watcher's own rule applies here (§14): this cannot tell a person
 * with an editor from a `git pull` or a second agent, and should not pretend
 * to.
 *
 * A panel that has never been built has nothing to compare against, so nothing
 * is reported — the first build is not an edit.
 */
export async function noteForeignEdit(panelDir: string): Promise<string | null> {
  const authored = await readAuthored(panelDir)
  if (authored === null) return null

  let source: string
  try {
    source = await readFile(join(panelDir, SOURCE), 'utf8')
  } catch {
    return null
  }

  const now = fingerprint(source)
  if (now.sha === authored.sha) return null

  const text = describeChange(authored, now)
  await appendEvent(panelDir, text)
  // Updated after the record, so a failed append means it is noticed again
  // rather than lost. Reporting twice is a nuisance; reporting never is the
  // bug this file exists for.
  await recordAuthored(panelDir, source)
  return text
}

/** Record an authored act that is not a source edit — a rollback, for now. */
export async function appendEvent(panelDir: string, text: string): Promise<void> {
  await appendTranscript(panelDir, {
    id: `${String(Date.now())}-e`,
    role: 'event',
    text,
    at: new Date().toISOString(),
  })
}

/**
 * What has happened to this panel since the builder last spoke.
 *
 * Read from the transcript rather than tracked separately: the builder's own
 * last turn is already recorded there, so "since" needs no extra bookkeeping
 * and cannot drift from what the panel's history says.
 */
export function changesSince(thread: readonly StoredMessage[]): readonly string[] {
  let spoke = -1
  for (let index = thread.length - 1; index >= 0; index--) {
    if (thread[index]?.role === 'assistant') {
      spoke = index
      break
    }
  }
  return thread
    .slice(spoke + 1)
    .filter((message) => message.role === 'event')
    .map((message) => message.text)
}

/**
 * The orientation a resumed builder needs before its instruction.
 *
 * Empty when nothing happened, so an ordinary revision reads exactly as it did
 * before. When something did, the last line is the one that matters: a builder
 * resuming with an authoritative-feeling memory of a file that has since
 * changed is worse than one resuming with none.
 */
export async function sinceYourLastTurn(panelDir: string): Promise<string> {
  const changes = changesSince(await readTranscript(panelDir))
  if (changes.length === 0) return ''
  return [
    'SINCE YOUR LAST TURN',
    ...changes.map((change) => `- ${change}`),
    '',
    'What is on disk is not what you last wrote. Read the file before you change',
    'anything, and keep the parts you did not write — they are someone else’s',
    'work, and overwriting them is the one outcome worth any amount of rereading',
    'to avoid.',
  ].join('\n')
}
