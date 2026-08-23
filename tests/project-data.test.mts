import {
  archiveName,
  clearProjectData,
  rotateConversation,
  type ProjectData,
} from '../src/main/projectData.ts'
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}` + (ok ? '' : `  got ${JSON.stringify(actual)}`))
}

const exists = async (target: string): Promise<boolean> => {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

/* ------------------------------------------------------- archive naming -- */

// `:` is illegal in a Windows filename, and a name nobody can write is a name
// that fails on someone else's machine rather than on ours.
check('the stamp carries no colons', archiveName(new Date('2026-08-21T14:32:05.123Z')), '2026-08-21T14-32-05Z.jsonl')
check('milliseconds are dropped', archiveName(new Date('2026-01-02T03:04:05.000Z')), '2026-01-02T03-04-05Z.jsonl')

/* ------------------------------------------------------------- fixtures -- */

const message = (id: string): string =>
  `${JSON.stringify({ id, role: 'user', text: id, at: '2026-08-21T00:00:00.000Z' })}\n`

async function project(): Promise<ProjectData> {
  const root = await mkdtemp(join(tmpdir(), 'layers-reset-'))
  const layers = join(root, '.layers')
  const data: ProjectData = {
    thread: join(layers, 'conversation', 'thread.jsonl'),
    archive: join(layers, 'conversation', 'archive'),
    conversation: join(layers, 'conversation'),
    panels: join(layers, 'panels'),
    layouts: join(layers, 'layouts'),
    digest: join(layers, 'digest.md'),
    memory: join(layers, 'memory.md'),
  }
  await mkdir(data.conversation, { recursive: true })
  await mkdir(data.layouts, { recursive: true })
  await mkdir(join(data.panels, 'grid'), { recursive: true })
  await mkdir(join(data.panels, 'chart', 'versions'), { recursive: true })
  await writeFile(join(data.panels, 'grid', 'panel.jsx'), 'export default () => null\n', 'utf8')
  await writeFile(join(layers, 'project.json'), '{"name":"p"}\n', 'utf8')
  await writeFile(data.digest, '# digest\n', 'utf8')
  await writeFile(data.memory, '- Weeks start on Monday.  [told · 2026-08-23]\n', 'utf8')
  await writeFile(data.thread, message('a') + message('b'), 'utf8')
  return data
}

/* -------------------------------------------------------------- rotation -- */

{
  const data = await project()
  const first = await rotateConversation(data, new Date('2026-08-21T14:32:05.000Z'))

  check('rotating reports what moved', first.messages, 2)
  check('the thread is gone', await exists(data.thread), false)
  check('the archive holds it', await readdir(data.archive), ['2026-08-21T14-32-05Z.jsonl'])
  // The promise the button makes is "start a new one", not "destroy the old one".
  check(
    'the archived thread is intact',
    await readFile(join(data.archive, '2026-08-21T14-32-05Z.jsonl'), 'utf8'),
    message('a') + message('b'),
  )

  // Clicking twice in the same second must not overwrite the first archive.
  await writeFile(data.thread, message('c'), 'utf8')
  await rotateConversation(data, new Date('2026-08-21T14:32:05.000Z'))
  check('a same-second rotation does not clobber', (await readdir(data.archive)).sort(), [
    '2026-08-21T14-32-05Z-2.jsonl',
    '2026-08-21T14-32-05Z.jsonl',
  ])

  // Already new: pressing it again should be a no-op, not an empty archive file.
  const empty = await rotateConversation(data, new Date('2026-08-21T15:00:00.000Z'))
  check('rotating with no thread archives nothing', empty, { archived: null, messages: 0 })
  check('and writes no file', (await readdir(data.archive)).length, 2)
}

/* ----------------------------------------------------------------- reset -- */

{
  const data = await project()
  await rotateConversation(data, new Date('2026-08-20T09:00:00.000Z'))
  await writeFile(data.thread, message('c'), 'utf8')
  await writeFile(join(data.layouts, 'default.json'), '{"panels":[]}\n', 'utf8')

  const cleared = await clearProjectData(data)

  // Counted before deleting: a summary of what actually went.
  check('reset counts panels', cleared.panels, 2)
  check('reset counts the live thread', cleared.messages, 1)
  check('reset counts archived threads', cleared.archives, 1)

  check('panels are gone', await exists(data.panels), false)
  check('the conversation is gone', await exists(data.conversation), false)
  check('archives go with it', await exists(data.archive), false)
  check('layouts are gone', await exists(data.layouts), false)
  check('the digest is gone', await exists(data.digest), false)
  // Memory is knowledge the agent wrote *about this project*, so it goes with
  // the rest of what Layers wrote — a reset that left it behind would carry the
  // old project's conventions into the empty one.
  check('and what the agent remembered goes with it', await exists(data.memory), false)

  // What makes this a reset rather than a delete: the project is still a project.
  const layers = join(data.panels, '..')
  check('project.json survives', await exists(join(layers, 'project.json')), true)

  // Has to work on a tree that is already half gone — which is exactly when
  // someone reaches for it.
  const again = await clearProjectData(data)
  check('a second reset is not an error', again, { panels: 0, messages: 0, archives: 0 })
}

console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
