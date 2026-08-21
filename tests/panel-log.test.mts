import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendPanelLog,
  entry,
  KEEP_BYTES,
  LOG_FILE,
  MAX_ENTRY_CHARS,
  MAX_LOG_BYTES,
  parseLog,
  readPanelLog,
} from '../src/main/panelLog.ts'

/**
 * The log's whole value is being trustworthy about what it contains — a
 * shortened log read as a complete one sends someone hunting a bug that is not
 * there. So the cases that matter are the boundaries: what it drops, whether it
 * says so, and what it does with input it cannot parse.
 */

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

const dir = async (): Promise<string> => mkdtemp(join(tmpdir(), 'layers-log-'))

/* ------------------------------------------------------------- the basics -- */

{
  const panel = await dir()
  check('a panel that never ran has no log, and that is not an error', await readPanelLog(panel), [])

  await appendPanelLog(panel, entry('note', 'sniffed ; as the delimiter'))
  const log = await readPanelLog(panel)
  check('the first entry is a banner', log[0]?.kind, 'banner')
  check(
    'and it says the contents are untrusted',
    (log[0]?.text ?? '').toLowerCase().includes('untrusted'),
    true,
  )
  check('the note follows it', log[1]?.text, 'sniffed ; as the delimiter')
  check('nothing else is invented', log.length, 2)

  await appendPanelLog(panel, entry('note', 'found 4 columns'))
  const twice = await readPanelLog(panel)
  check('the banner is written once, not per append', twice.filter((e) => e.kind === 'banner').length, 1)
  check('and order is oldest first', twice.map((e) => e.text).at(-1), 'found 4 columns')
}

/* ----------------------------------------------------------------- clamps -- */

{
  const panel = await dir()
  const long = 'x'.repeat(MAX_ENTRY_CHARS + 500)
  await appendPanelLog(panel, entry('note', long))
  const [, only] = await readPanelLog(panel)
  check('an oversized entry is clamped', (only?.text.length ?? 0) < long.length, true)
  check('and says how much it cut', only?.text.includes('500 more chars'), true)

  await appendPanelLog(panel, entry('note', 'line one\n\tline two   spaced'))
  const flat = (await readPanelLog(panel)).at(-1)
  // One entry per line is the file's only structural promise; a newline inside a
  // text field would break every reader that splits on them.
  check('newlines and runs of space are flattened', flat?.text, 'line one line two spaced')
}

/* ------------------------------------------------------------ compaction -- */

const ENTRY_BYTES = 1000
const filler = 'y'.repeat(ENTRY_BYTES)
const spam = async (panel: string, count: number, tag: string): Promise<void> => {
  for (let index = 0; index < count; index++) {
    await appendPanelLog(panel, entry('note', `${tag}${String(index)} ${filler}`))
  }
}
const sizeOf = async (panel: string): Promise<number> =>
  (await readFile(join(panel, LOG_FILE), 'utf8')).length

{
  // Sized to cross the trigger exactly once: compaction drops to KEEP_BYTES, and
  // what is written afterwards is not enough to reach the trigger again. That is
  // what makes the arithmetic below checkable — the marker reports the most
  // recent compaction, and older markers are deliberately not kept.
  const panel = await dir()
  const written = Math.ceil((MAX_LOG_BYTES * 1.2) / ENTRY_BYTES)
  await spam(panel, written, '')

  const after = await readPanelLog(panel, 10_000)
  const notes = after.filter((e) => e.kind === 'note')
  const truncated = after.filter((e) => e.kind === 'truncated')

  check('compaction happened', notes.length < written, true)
  check('the loss is recorded, not silent', truncated.length, 1)
  check(
    'and every entry is accounted for — dropped plus kept is what was written',
    truncated[0]?.text.startsWith(`${String(written - notes.length)} older entries`),
    true,
  )

  // The tail is what anyone is asking about, so it is what has to survive.
  check('the newest entry survives', notes.at(-1)?.text.startsWith(String(written - 1)), true)
  check('the oldest does not', notes.some((e) => e.text.startsWith('0 ')), false)
  check('the banner survives compaction', after[0]?.kind, 'banner')
}

{
  // The standing bound is the trigger plus one entry, not KEEP_BYTES: the file is
  // meant to grow back toward the trigger between compactions, and asserting the
  // tighter number would be asserting continuous rewriting.
  const panel = await dir()
  await spam(panel, Math.ceil((MAX_LOG_BYTES * 4) / ENTRY_BYTES), 'a')
  check('sustained logging stays bounded', (await sizeOf(panel)) < MAX_LOG_BYTES * 2, true)
  check('and compacts to the keep budget when it does run', (await sizeOf(panel)) > KEEP_BYTES / 2, true)

  // Bookkeeping must not accumulate: a long-lived log would otherwise fill with
  // notices about itself.
  const after = await readPanelLog(panel, 10_000)
  check('many compactions leave one banner', after.filter((e) => e.kind === 'banner').length, 1)
  check('and one truncation marker', after.filter((e) => e.kind === 'truncated').length, 1)
}

/* --------------------------------------------------------------- parsing -- */

check('an empty file parses to nothing', parseLog(''), [])
check('blank lines are skipped', parseLog('\n\n'), [])
// The frame can be killed mid-append, so a torn last line is normal rather than
// corruption — failing the whole read over it would lose the history above it.
check(
  'a torn final line is skipped, not fatal',
  parseLog('{"at":"t","kind":"note","text":"kept"}\n{"at":"t","kind":"not').map((e) => e.text),
  ['kept'],
)
check(
  'an entry missing its fields is skipped',
  parseLog('{"at":"t"}\n{"at":"t","kind":"note","text":"kept"}').length,
  1,
)

{
  // A hand-edited log should not be able to crash the reader either.
  const panel = await dir()
  await writeFile(join(panel, LOG_FILE), 'not json at all\n', 'utf8')
  check('a garbage file reads as empty', await readPanelLog(panel), [])
  await appendPanelLog(panel, entry('note', 'still works'))
  check('and can still be appended to', (await readPanelLog(panel)).at(-1)?.text, 'still works')
}

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
