import { mkdtemp, mkdir, writeFile, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freeName, safeName } from '../src/main/fileNaming.ts'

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

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
