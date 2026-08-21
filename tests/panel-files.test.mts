import {
  readProjectBytes,
  readProjectFile,
  resolveInsideProject,
} from '../src/main/panelFiles.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}` + (ok ? '' : `  got ${JSON.stringify(actual)}`))
}
const P = '/home/u/proj'
const inside = (p: string) => resolveInsideProject(P, p) !== null

check('a project-relative path resolves', resolveInsideProject(P, '.layers/panels/grid/panel.jsx'), `${P}/.layers/panels/grid/panel.jsx`)
// Where dropped files actually land, so this is the common case, not an edge one.
check('a plain filename resolves', inside('data.csv'), true)
check('a nested path resolves', inside('src/deep/x.json'), true)

// A generated panel asking for these is the case that matters: the frame has no
// filesystem precisely so the host can refuse.
check('parent traversal is refused', inside('../secrets.txt'), false)
check('deep traversal is refused', inside('a/../../../etc/passwd'), false)
check('an absolute path is refused', inside('/etc/passwd'), false)
check('a null byte is refused', inside('a\0b'), false)
check('traversal back inside is allowed', inside('src/../data.csv'), true)
check('a sibling project is refused', inside('../proj2/x'), false)

/* ------------------------------------------------------------- bytes ------ */

// The bug this exists to prevent: utf8 decoding does not fail on binary input,
// it succeeds and lies. A mesh read as text comes back full of U+FFFD.
const { mkdtemp, writeFile } = await import('node:fs/promises')
const { tmpdir } = await import('node:os')
const { join } = await import('node:path')

const root = await mkdtemp(join(tmpdir(), 'layers-bytes-'))
// A binary STL header: 80 bytes of junk, then a little-endian triangle count.
const binary = new Uint8Array(84)
binary[0] = 0x80
binary[1] = 0xff
binary[2] = 0x00
binary[3] = 0xfe
new DataView(binary.buffer).setUint32(80, 7, true)
await writeFile(join(root, 'model.stl'), binary)

const asBytes = await readProjectBytes(root, 'model.stl')
check('bytes come back undecoded', Array.from(asBytes.bytes?.slice(0, 4) ?? []), [128, 255, 0, 254])
check(
  'and are parseable — the whole point',
  new DataView(asBytes.bytes!.buffer, asBytes.bytes!.byteOffset).getUint32(80, true),
  7,
)

const asText = await readProjectFile(root, 'model.stl')
check(
  'the same file read as text is silently corrupted',
  asText.text?.includes('\uFFFD'),
  true,
)

check(
  'containment applies to bytes too',
  (await readProjectBytes(root, '../outside.stl')).bytes,
  null,
)
check(
  'a missing file is an error, not a throw',
  (await readProjectBytes(root, 'nope.stl')).error,
  'Cannot read nope.stl',
)

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
