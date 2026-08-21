import { mkdtemp, mkdir, writeFile, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freeName, safeName } from '../src/main/fileNaming.ts'
import { withAttachments, type AttachedFile } from '../src/shared/files.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}` + (ok ? '' : `  got ${JSON.stringify(actual)}`))
}

check('a plain name is kept', safeName('/tmp/data.csv'), 'data.csv')
// A dropped path must never be able to point outside the files directory.
check('traversal is reduced to a segment', safeName('../../etc/passwd'), 'passwd')
check('a bare dot-dot becomes a placeholder', safeName('/tmp/..'), 'file')
// On POSIX a backslash is a legal filename character, so basename keeps it and
// it is neutralised rather than treated as a separator. Either way, what comes
// out is a single segment that cannot point anywhere.
check('a backslash in a segment is neutralised', safeName('a/b\\c.txt'), 'b-c.txt')

const dir = await mkdtemp(join(tmpdir(), 'attach-'))
await mkdir(dir, { recursive: true })

check('a free name is used as is', await freeName(dir, 'data.csv'), 'data.csv')

await writeFile(join(dir, 'data.csv'), 'original', 'utf8')
check('a taken name is suffixed', await freeName(dir, 'data.csv'), 'data-2.csv')

await writeFile(join(dir, 'data-2.csv'), 'x', 'utf8')
check('suffixes keep counting', await freeName(dir, 'data.csv'), 'data-3.csv')

await writeFile(join(dir, 'notes'), 'x', 'utf8')
check('extensionless names still suffix', await freeName(dir, 'notes'), 'notes-2')

check('the original is untouched', await readFile(join(dir, 'data.csv'), 'utf8'), 'original')
check('nothing extra was created', (await readdir(dir)).sort(), ['data-2.csv', 'data.csv', 'notes'])

/* ------------------------------------------------- staging and sending ---- */

// Dropping stages rather than sends, so by the time a message is composed the
// user has had their say. These are the rules for what that message looks like.
const csv: AttachedFile = { name: 'data.csv', relativePath: 'data.csv', bytes: 2048 }
const stl: AttachedFile = { name: 'model.stl', relativePath: 'model.stl', bytes: 1024 * 1024 }

check('nothing staged leaves the draft alone', withAttachments('hello', []), 'hello')

// The instruction leads. The agent reads top-down, and what the user wants is
// the part that should not be buried under a file listing.
check(
  'the words come first, the file list second',
  withAttachments('plot revenue by month', [csv]),
  'plot revenue by month\n\nAttached file:\n- data.csv (2.0 kB)',
)

// Dropping a file and pressing Enter with no note is a complete thought — this
// is the old send-on-drop behaviour, kept as the empty case rather than removed.
check(
  'an empty draft still sends the announcement',
  withAttachments('', [csv]),
  'Attached file:\n- data.csv (2.0 kB)',
)

check(
  'several files are counted and listed',
  withAttachments('compare these', [csv, stl]),
  'compare these\n\nAttached 2 files:\n- data.csv (2.0 kB)\n- model.stl (1.0 MB)',
)

// Paths are relative to the project root, which is where dropped files land, so
// what the agent is handed is exactly what usePanelFile takes.
check('the path is root-relative, with no prefix to strip', csv.relativePath, 'data.csv')

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
