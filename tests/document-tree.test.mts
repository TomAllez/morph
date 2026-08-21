import {
  MAX_DEPTH,
  MAX_PER_DIRECTORY,
  readDocumentTree,
} from '../src/main/documentTree.ts'
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DocumentNode } from '../src/shared/documents.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

/* -------------------------------------------------------------- fixtures -- */

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'layers-documents-'))
  await mkdir(join(root, '.layers', 'panels', 'grid'), { recursive: true })
  await writeFile(join(root, '.layers', 'panels', 'grid', 'panel.jsx'), 'x')
  return root
}

const names = (nodes: readonly DocumentNode[]): string[] => nodes.map((node) => node.name)

/* ------------------------------------------------------------ exclusions -- */

{
  const root = await project()
  await writeFile(join(root, 'revenue.csv'), 'a,b\n1,2\n')
  await writeFile(join(root, '.env'), 'SECRET=1')
  await writeFile(join(root, '.gitignore'), 'x')
  await mkdir(join(root, 'node_modules', 'react'), { recursive: true })
  await writeFile(join(root, 'node_modules', 'react', 'index.js'), 'x')
  await mkdir(join(root, 'dist'))
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src', 'main.ts'), 'x')

  const tree = await readDocumentTree(root)

  // The rule the whole feature rests on: `.layers/` holds what Layers made, and
  // the rail is for what the work is about (DESIGN §9).
  check('the rail hides .layers', names(tree.documents).includes('.layers'), false)
  // A dotfile is hidden by the same convention a file manager honours, and `.env`
  // in particular is not something to put one click from an agent that reads files.
  check('dotfiles are hidden', names(tree.documents).includes('.env'), false)
  check('build output and dependencies are hidden', names(tree.documents), ['src', 'revenue.csv'])
  // Directories first, then files — the order a file manager uses, and stable
  // across openings so a row does not move between two clicks.
  check('directories sort before files', names(tree.documents), ['src', 'revenue.csv'])
  check('a nested path is project-relative with / separators', tree.documents[0]?.children[0]?.relativePath, 'src/main.ts')
  check('a file carries its size', tree.documents[1]?.bytes, 8)
  check('a directory has no size of its own', tree.documents[0]?.bytes, 0)
  check('nothing is truncated', tree.truncated, false)
}

/* ---------------------------------------------------------------- symlinks -- */

{
  const root = await project()
  await writeFile(join(root, 'real.csv'), 'a\n')
  await symlink(join(root, 'real.csv'), join(root, 'linked.csv'))
  // A link back up the tree is a cycle, and a cycle in a recursive walk is a
  // hang — which reads as the app freezing on open, with nothing to explain it.
  await mkdir(join(root, 'inner'))
  await symlink(root, join(root, 'inner', 'loop'))

  const tree = await readDocumentTree(root)
  check('a symlinked file is a document', names(tree.documents).includes('linked.csv'), true)
  check('a symlinked directory is not followed', names(tree.documents[0]?.children ?? []), [])
}

/* -------------------------------------------------------------------- caps -- */

{
  const root = await project()
  // One past the limit, so the cap is exercised rather than merely reached.
  for (let i = 0; i <= MAX_PER_DIRECTORY; i++) {
    await writeFile(join(root, `f${String(i).padStart(4, '0')}.txt`), 'x')
  }

  const tree = await readDocumentTree(root)
  check('a directory lists at most the per-directory cap', tree.documents.length, MAX_PER_DIRECTORY)
  // Announced rather than silent: a listing that stops without saying so is read
  // as complete, and then the project appears not to contain a file it does.
  check('and says that it stopped', tree.truncated, true)
}

{
  const root = await project()
  let deep = root
  for (let i = 0; i < MAX_DEPTH + 2; i++) {
    deep = join(deep, `d${String(i)}`)
    await mkdir(deep)
  }
  await writeFile(join(deep, 'buried.txt'), 'x')

  let node = (await readDocumentTree(root)).documents[0]
  let depth = 1
  while (node?.children[0] !== undefined) {
    node = node.children[0]
    depth++
  }
  check('the walk stops at the depth cap', depth, MAX_DEPTH)
  // The deepest directory is still *listed* — you can see it is there — it simply
  // is not opened, and says it has more inside.
  check('the deepest directory admits it has contents', node?.truncated, true)
  check('and is a directory, not a leaf file', node?.directory, true)
}

/* ------------------------------------------------------------- degradation -- */

{
  const tree = await readDocumentTree(join(tmpdir(), 'layers-documents-does-not-exist'))
  // An unreadable root is an empty rail, not a thrown walk: this is drawn on every
  // project open, and a folder that moved should leave the rail blank.
  check('an unreadable root is empty rather than an error', tree, { documents: [], truncated: false })
}

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
