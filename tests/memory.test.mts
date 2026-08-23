import {
  EMPTY_MEMORY,
  MAX_ENTRIES,
  evict,
  forget,
  formatMemory,
  loadMemory,
  parseMemory,
  remember,
  saveMemory,
  type MemoryEntry,
} from '../src/main/memory.ts'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

const entry = (text: string, pinned = false, at = '2026-01-01'): MemoryEntry => ({
  text,
  source: 'told',
  pinned,
  at,
})

/* ---------------------------------------------------------- the page -- */

const PAGE = `# Memory

The revenue files come from the finance export.

- The revenue files use semicolons and DD/MM dates.  [told · 2026-03-11]
- Prefers small multiples over one dense chart.  [observed · 2026-03-14]
- The "amount" column is net, not gross.  [told · pinned · 2026-04-02]
`

{
  const memory = parseMemory(PAGE)
  check('entries are read off the page', memory.entries.length, 3)
  // A guess must be visible as a guess (§3): the page shows which lines are
  // the agent's theory of you and which are things you said.
  check('and keep whether they were told or observed', memory.entries.map((e) => e.source), [
    'told',
    'observed',
    'told',
  ])
  check('a correction is pinned', memory.entries[2]?.pinned, true)
  check('a plain one is not', memory.entries[0]?.pinned, false)
  // The preamble is a person's to write. Prose above the entries survives every
  // round trip, which is what makes absorbing an existing digest safe.
  check(
    'prose above the entries is left alone',
    memory.preamble,
    '# Memory\n\nThe revenue files come from the finance export.',
  )
  check('and the page round-trips', parseMemory(formatMemory(memory)).entries, memory.entries)
}

// A bullet that is not stamped is prose in a list, not an entry — reformatting
// it into one would be this file editing something a person wrote.
check('an unstamped bullet stays prose', parseMemory('- just a note\n').entries, [])
check('an empty page is a normal state', parseMemory('').entries, [])
check('and formats back to nothing', formatMemory(EMPTY_MEMORY), '')

/* ------------------------------------------------------------ writing -- */

{
  const written = remember(EMPTY_MEMORY, { text: 'Dates are day-first.', source: 'told' }, '2026-08-23')
  check('a line is written with its stamp', written.memory.entries[0], {
    text: 'Dates are day-first.',
    source: 'told',
    pinned: false,
    at: '2026-08-23',
  })
  check('and reads back as one line', written.line, '- Dates are day-first.  [told · 2026-08-23]')
  check('nothing was dropped to fit it', written.dropped, [])
}

{
  // Being told the same thing twice is usually a correction, so a restatement
  // moves the entry rather than doubling it — and may promote it to pinned.
  const first = remember(EMPTY_MEMORY, { text: 'Amounts are net.', source: 'observed' }, '2026-01-01')
  const again = remember(
    first.memory,
    { text: 'amounts   are NET', source: 'told', pinned: true },
    '2026-02-02',
  )
  check('restating a claim does not double it', again.memory.entries.length, 1)
  check('and it is reported as an update', again.replaced, true)
  check('the newer wording and stamp win', again.memory.entries[0]?.at, '2026-02-02')
  check('and a correction pins it', again.memory.entries[0]?.pinned, true)

  // Promotion is one-way: an entry pinned by a correction is not un-pinned by
  // a later casual restatement.
  const casual = remember(again.memory, { text: 'Amounts are net.', source: 'observed' }, '2026-03-03')
  check('a later mention does not un-pin it', casual.memory.entries[0]?.pinned, true)
}

/* ------------------------------------------------------------ the cap -- */

{
  const full = Array.from({ length: MAX_ENTRIES }, (_, index) => entry(`fact ${String(index)}`))
  const { kept, dropped } = evict([...full, entry('one more')])
  check('the page stays a page', kept.length, MAX_ENTRIES)
  // Named, not silently trimmed: a memory that quietly got shorter is the same
  // failure as one that quietly got longer.
  check('and says which line went', dropped.map((e) => e.text), ['fact 0'])
  check('the newest survives', kept[kept.length - 1]?.text, 'one more')
}

{
  // What a person took the trouble to correct is the thing least safe to drop.
  const entries = [entry('old pinned', true), entry('old plain'), entry('newer plain')]
  const { kept, dropped } = evict(entries, 2)
  check('pinned entries go last', dropped.map((e) => e.text), ['old plain'])
  check('and the pin survives eviction', kept.map((e) => e.text), ['old pinned', 'newer plain'])
}

{
  // Only when nothing else is left does a pinned entry go, oldest first.
  const { kept, dropped } = evict([entry('a', true), entry('b', true)], 1)
  check('a page of nothing but corrections still fits the cap', kept.length, 1)
  check('and the oldest correction is the one that goes', dropped.map((e) => e.text), ['a'])
}

/* ---------------------------------------------------------- forgetting -- */

{
  const page = { preamble: 'kept', entries: [entry('Amounts are net.'), entry('Dates are day-first.')] }
  const gone = forget(page, 'day-first')
  check('an entry can be removed by naming part of it', gone.ok, true)
  check('and only that one goes', gone.ok && gone.memory.entries.map((e) => e.text), ['Amounts are net.'])
  check('the preamble is untouched', gone.ok && gone.memory.preamble, 'kept')

  // Deleting the wrong line is invisible until it matters, so an ambiguous
  // match asks rather than picks (I7).
  const ambiguous = forget(page, 'are')
  check('an ambiguous match refuses', ambiguous.ok, false)
  check('and lists what it matched', !ambiguous.ok && ambiguous.reason.includes('2 entries'), true)

  const missing = forget(page, 'nothing like this')
  check('a match with no hits says so', !missing.ok && missing.reason.startsWith('Nothing in memory'), true)
}

/* ------------------------------------------------------------- on disk -- */

{
  const dir = await mkdtemp(join(tmpdir(), 'layers-memory-'))
  const path = join(dir, 'memory.md')
  const digest = join(dir, 'digest.md')

  check('no page and no digest is an empty page', await loadMemory(path, digest), EMPTY_MEMORY)

  // The absorption (§20), done the only way that keeps what people wrote: an
  // existing digest becomes the new page's preamble the first time it is read.
  await writeFile(digest, 'Sales data is exported weekly.\n', 'utf8')
  const absorbed = await loadMemory(path, digest)
  check('a digest becomes the page it was always going to be', absorbed.preamble, 'Sales data is exported weekly.')
  check('with no entries invented from it', absorbed.entries, [])

  const written = remember(absorbed, { text: 'Weeks start on Monday.', source: 'told' }, '2026-08-23')
  await saveMemory(path, written.memory)
  const reloaded = await loadMemory(path, digest)
  check('what was absorbed survives the first write', reloaded.preamble, 'Sales data is exported weekly.')
  check('beside what was remembered', reloaded.entries.map((e) => e.text), ['Weeks start on Monday.'])

  // Once the page exists the digest is no longer consulted — it is absorbed,
  // not merged on every read, or editing the page could never remove a line.
  await writeFile(digest, 'Something else entirely.\n', 'utf8')
  check('and the digest is not read again', (await loadMemory(path, digest)).preamble, 'Sales data is exported weekly.')
}

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
