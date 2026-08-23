import {
  changesSince,
  describeChange,
  fingerprint,
  noteForeignEdit,
  recordAuthored,
  sinceYourLastTurn,
} from '../src/main/panelEdits.ts'
import { appendTranscript, readTranscript } from '../src/main/panelTranscript.ts'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StoredMessage } from '../src/shared/conversation.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

const message = (role: StoredMessage['role'], text: string): StoredMessage => ({
  id: `${role}-${text}`,
  role,
  text,
  at: new Date().toISOString(),
})

/* ------------------------------------------------------------ the check -- */

check('the same source is the same fingerprint', fingerprint('a\nb').sha, fingerprint('a\nb').sha)
check('a changed byte is a different one', fingerprint('a\nb').sha === fingerprint('a\nc').sha, false)
check(
  'a change that grows the file says so',
  describeChange(fingerprint('a\nb'), fingerprint('a\nb\nc')),
  'panel.jsx changed outside the builder — 2 lines became 3.',
)
check(
  'a change that does not says that instead',
  describeChange(fingerprint('a\nb'), fingerprint('a\nc')),
  'panel.jsx changed outside the builder — 2 lines, edited in place.',
)

/* ------------------------------------------------- what the builder wrote -- */

const dir = await mkdtemp(join(tmpdir(), 'layers-edits-'))
const source = join(dir, 'panel.jsx')
const BUILT = 'export default function Panel() {\n  return <div>one</div>\n}\n'

// A panel that has never been built has nothing to compare against, and a
// first build is not an edit.
await writeFile(source, BUILT, 'utf8')
check('an unbuilt panel reports nothing', await noteForeignEdit(dir), null)

await recordAuthored(dir, BUILT)
check('the builder writing its own file is not an edit', await noteForeignEdit(dir), null)

// The case the whole file exists for: someone opened the panel in an editor —
// most likely with the app closed, which is why this is a comparison and not a
// watcher hook.
await writeFile(source, `${BUILT}// a line I added myself\n`, 'utf8')
const noticed = await noteForeignEdit(dir)
check(
  'an edit from outside is noticed',
  noticed,
  'panel.jsx changed outside the builder — 4 lines became 5.',
)
check('and recorded in the transcript as an act, not a remark', (await readTranscript(dir)).map((entry) => entry.role), [
  'event',
])
// Reported once: the fingerprint moves with it, so the next look sees the file
// the builder has now been told about.
check('and reported once, not on every look', await noteForeignEdit(dir), null)

// A build that failed to fingerprint would report a phantom edit; a build that
// wrote the file again clears the flag the honest way.
await recordAuthored(dir, 'export default function Panel() { return null }\n')
await writeFile(source, 'export default function Panel() { return null }\n', 'utf8')
check('a fresh build settles it again', await noteForeignEdit(dir), null)

/* ------------------------------------------------ what the builder is told -- */

check(
  'nothing happened means nothing is said',
  changesSince([message('user', 'make it blue'), message('assistant', 'Done.')]),
  [],
)
check(
  'an act after the builder last spoke is reported',
  changesSince([
    message('assistant', 'Done.'),
    message('event', 'panel.jsx changed outside the builder — 4 lines became 5.'),
  ]),
  ['panel.jsx changed outside the builder — 4 lines became 5.'],
)
// The builder's own turn is the boundary, so an edit it has already been told
// about is not raised a second time.
check(
  'an act it was already told about is not repeated',
  changesSince([
    message('event', 'panel.jsx changed outside the builder — 4 lines became 5.'),
    message('user', 'now make it sortable'),
    message('assistant', 'Done.'),
    message('event', 'Rolled back to the last accepted version.'),
  ]),
  ['Rolled back to the last accepted version.'],
)
check(
  'a panel that has never been built reports every act',
  changesSince([message('event', 'Rolled back to the last accepted version.')]),
  ['Rolled back to the last accepted version.'],
)

{
  const quiet = await mkdtemp(join(tmpdir(), 'layers-quiet-'))
  await appendTranscript(quiet, message('user', 'make it blue'))
  await appendTranscript(quiet, message('assistant', 'Done.'))
  // An ordinary revision has to read exactly as it did before this existed —
  // the notice is the exception, not a new preamble on every turn.
  check('a quiet panel adds nothing to the prompt', await sinceYourLastTurn(quiet), '')
}

{
  const edited = await mkdtemp(join(tmpdir(), 'layers-edited-'))
  await appendTranscript(edited, message('assistant', 'Done.'))
  await appendTranscript(edited, message('event', 'panel.jsx changed outside the builder — 4 lines became 5.'))
  const notice = await sinceYourLastTurn(edited)
  check('an edited panel leads with what happened', notice.startsWith('SINCE YOUR LAST TURN'), true)
  check('names the change', notice.includes('4 lines became 5'), true)
  // The load-bearing sentence: resuming with an authoritative-feeling memory of
  // a file that has since changed is worse than resuming with none.
  check('and tells it to read before writing', notice.includes('Read the file before you change'), true)
}

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
