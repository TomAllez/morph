import { readFile, writeFile } from 'node:fs/promises'

/**
 * What a later session must not have to be told again (DESIGN §20).
 *
 * `memory.md` is one page, committed, and injected into the conversation agent
 * and every panel builder. It absorbs `digest.md`, which was already this file
 * wearing a narrower name — a stated, agent-written, committed page of things a
 * builder must know — and which stayed thin because nothing ever wrote to it
 * except on request.
 *
 * The file has two halves and they have different owners. The **preamble** is
 * whatever prose is at the top: conventions, a paragraph about the domain, an
 * absorbed digest. A person writes that, and nothing here rewrites it. The
 * **entries** are the stamped lines below it, and they are what `remember` and
 * `forget` manipulate:
 *
 *     - The revenue files use semicolons and DD/MM dates.  [told · 2026-03-11]
 *     - Prefers small multiples over one dense chart.      [observed · 2026-03-14]
 *     - The "amount" column is net, not gross.             [told · pinned · 2026-04-02]
 *
 * `told` and `observed` are §3's standing rule that a guess must be visible as
 * a guess, applied where it matters most: an inference the agent drew from
 * watching someone is a weaker claim than something they said, and a person
 * reading the page back should be able to tell in one glance which entries are
 * the agent's theory of them.
 */

/** One page. Beyond this it stops being a page a person reads. */
export const MAX_ENTRIES = 40

export type MemorySource = 'told' | 'observed'

export interface MemoryEntry {
  readonly text: string
  readonly source: MemorySource
  /** A correction. Pinned entries are the last to go when the page is full. */
  readonly pinned: boolean
  /** ISO date, no time: this is a page, not a log. */
  readonly at: string
}

export interface Memory {
  /** Free prose above the entries. A person's to write; never rewritten here. */
  readonly preamble: string
  readonly entries: readonly MemoryEntry[]
}

export const EMPTY_MEMORY: Memory = { preamble: '', entries: [] }

const ENTRY = /^-\s+(.*?)\s*\[([^\]]+)\]\s*$/

function parseEntry(line: string): MemoryEntry | null {
  const match = ENTRY.exec(line)
  if (match === null) return null
  const [, text, stamp] = match
  if (text === undefined || stamp === undefined || text === '') return null
  const parts = stamp.split('·').map((part) => part.trim())
  const source = parts.includes('observed') ? 'observed' : 'told'
  const at = parts.find((part) => /^\d{4}-\d{2}-\d{2}$/.test(part)) ?? ''
  return { text, source, pinned: parts.includes('pinned'), at }
}

export function parseMemory(contents: string): Memory {
  const lines = contents.split('\n')
  const entries: MemoryEntry[] = []
  const preamble: string[] = []
  for (const line of lines) {
    const entry = parseEntry(line)
    // A `- ` line that is not stamped is prose in a list, not an entry — it
    // stays in the preamble rather than being silently reformatted into one.
    if (entry === null) preamble.push(line)
    else entries.push(entry)
  }
  return { preamble: preamble.join('\n').trim(), entries }
}

function formatEntry(entry: MemoryEntry): string {
  const stamp = [entry.source, ...(entry.pinned ? ['pinned'] : []), entry.at]
    .filter((part) => part !== '')
    .join(' · ')
  return `- ${entry.text}  [${stamp}]`
}

export function formatMemory(memory: Memory): string {
  const body = memory.entries.map(formatEntry).join('\n')
  const preamble = memory.preamble.trim()
  if (preamble === '' && body === '') return ''
  return `${[preamble, body].filter((part) => part !== '').join('\n\n')}\n`
}

/**
 * Make room, and say what went.
 *
 * Pinned entries go last, the same reasoning that pins rejections in a summary:
 * the thing a person took the trouble to correct is the thing least safe to
 * forget. What is dropped is returned rather than discarded, because a memory
 * that quietly got shorter is the same failure as one that quietly got longer.
 */
export function evict(
  entries: readonly MemoryEntry[],
  limit = MAX_ENTRIES,
): { kept: MemoryEntry[]; dropped: MemoryEntry[] } {
  if (entries.length <= limit) return { kept: [...entries], dropped: [] }
  const kept = [...entries]
  const dropped: MemoryEntry[] = []
  // Oldest unpinned first; only when nothing else is left does a pinned entry
  // go, and it goes oldest-first too.
  while (kept.length > limit) {
    const index = kept.findIndex((entry) => !entry.pinned)
    const [gone] = kept.splice(index === -1 ? 0 : index, 1)
    if (gone !== undefined) dropped.push(gone)
  }
  return { kept, dropped }
}

/* ------------------------------------------------------------------ disk -- */

export async function loadMemory(path: string, digestPath?: string): Promise<Memory> {
  try {
    return parseMemory(await readFile(path, 'utf8'))
  } catch {
    /* Fall through to the digest, once. */
  }
  // The absorption, done the only way that keeps what people wrote: an existing
  // `digest.md` becomes this page's preamble the first time memory is read.
  // Nothing is deleted — the digest stops being *consulted*, which is the part
  // that matters, and a project that never had one simply starts empty.
  if (digestPath !== undefined) {
    try {
      const digest = (await readFile(digestPath, 'utf8')).trim()
      if (digest !== '') return { preamble: digest, entries: [] }
    } catch {
      /* No digest either: an empty page is a normal state. */
    }
  }
  return EMPTY_MEMORY
}

export async function saveMemory(path: string, memory: Memory): Promise<void> {
  await writeFile(path, formatMemory(memory), 'utf8')
}

/* ----------------------------------------------------------------- edits -- */

export interface Written {
  readonly memory: Memory
  /** The line as it will read on the page, for the record in the conversation. */
  readonly line: string
  readonly dropped: readonly MemoryEntry[]
  /** True when this replaced an entry that said the same thing. */
  readonly replaced: boolean
}

/** Same claim, however it was worded last time. */
function sameClaim(a: string, b: string): boolean {
  const flatten = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  return flatten(a) === flatten(b)
}

export function remember(
  memory: Memory,
  entry: { text: string; source: MemorySource; pinned?: boolean },
  today = new Date().toISOString().slice(0, 10),
): Written {
  const next: MemoryEntry = {
    text: entry.text.trim(),
    source: entry.source,
    pinned: entry.pinned ?? false,
    at: today,
  }
  // Re-stating something already on the page moves it rather than doubling it,
  // and a restatement is allowed to *promote* an entry to pinned — being told
  // the same thing twice is usually a correction.
  const existing = memory.entries.findIndex((candidate) => sameClaim(candidate.text, next.text))
  const without =
    existing === -1
      ? [...memory.entries]
      : memory.entries.filter((_, index) => index !== existing)
  const promoted: MemoryEntry =
    existing === -1
      ? next
      : { ...next, pinned: next.pinned || (memory.entries[existing]?.pinned ?? false) }

  const { kept, dropped } = evict([...without, promoted])
  return {
    memory: { preamble: memory.preamble, entries: kept },
    line: formatEntry(promoted),
    dropped,
    replaced: existing !== -1,
  }
}

export type Forgotten =
  | { readonly ok: true; readonly memory: Memory; readonly text: string }
  /** Said rather than guessed at: which entries matched, or that none did (I7). */
  | { readonly ok: false; readonly reason: string }

export function forget(memory: Memory, match: string): Forgotten {
  const needle = match.trim().toLowerCase()
  if (needle === '') return { ok: false, reason: 'Nothing to match on.' }
  const hits = memory.entries.filter((entry) => entry.text.toLowerCase().includes(needle))
  if (hits.length === 0) {
    return { ok: false, reason: `Nothing in memory matches "${match}".` }
  }
  if (hits.length > 1) {
    // Deleting the wrong one is invisible until it matters, so an ambiguous
    // match asks rather than picks.
    return {
      ok: false,
      reason: `"${match}" matches ${String(hits.length)} entries: ${hits
        .map((entry) => `"${entry.text}"`)
        .join(', ')}. Say which.`,
    }
  }
  const gone = hits[0]!
  return {
    ok: true,
    memory: { preamble: memory.preamble, entries: memory.entries.filter((entry) => entry !== gone) },
    text: gone.text,
  }
}
