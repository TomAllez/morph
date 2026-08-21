import { mkdtemp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acceptVersion, rollbackVersion, lastGood } from '../src/main/panelVersions.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`}`)
}

const dir = join(await mkdtemp(join(tmpdir(), 'panelver-')), 'demo')
await mkdir(dir, { recursive: true })
const src = join(dir, 'panel.jsx')

// A panel that has never mounted has nothing to fall back to.
await writeFile(src, 'V1', 'utf8')
check('rollback with no history is a no-op', await rollbackVersion(dir), false)

// First acceptance records the working version.
await acceptVersion(dir)
check('first accept snapshots', await readdir(join(dir, 'versions')), ['0001.jsx'])

// Accepting the same source again must not pile up duplicates.
await acceptVersion(dir)
check('re-accepting unchanged adds nothing', await readdir(join(dir, 'versions')), ['0001.jsx'])

// A second good version is kept alongside the first.
await writeFile(src, 'V2', 'utf8')
await acceptVersion(dir)
check('second accept snapshots', await readdir(join(dir, 'versions')), ['0001.jsx', '0002.jsx'])
check('last good is the newest', (await lastGood(dir))?.source, 'V2')

// A broken edit is reverted to the newest good version, not the oldest.
await writeFile(src, 'BROKEN', 'utf8')
check('rollback reports it acted', await rollbackVersion(dir), true)
check('source restored to last good', await readFile(src, 'utf8'), 'V2')

// Critically: rolling back again must NOT rewrite, or the watcher loops forever.
check('rollback at last good is a no-op', await rollbackVersion(dir), false)

// And the post-rollback accept must not create a duplicate snapshot.
await acceptVersion(dir)
check('accept after rollback adds nothing', await readdir(join(dir, 'versions')), ['0001.jsx', '0002.jsx'])

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
