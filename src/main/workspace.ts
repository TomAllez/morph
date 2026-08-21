import { ipcMain } from 'electron'
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { CONVERSATION_CHANNELS, type StoredMessage } from '../shared/conversation'
import { asMessage, parseConversation } from './conversationLog'
import {
  EMPTY_LAYOUT,
  LAYOUT_SCHEMA_VERSION,
  LAYOUT_CHANNELS,
  type PanelPlacement,
  type WorkspaceLayout,
} from '../shared/layout'
import { LAYERS_DIR, PROJECT_FILE, PROJECT_SCHEMA_VERSION } from '../shared/project'

/**
 * `.layers/` is the whole of a project's saved *machinery* — conversation,
 * panels, layouts (DESIGN §8). It sits at the project root so a workspace is
 * portable, diffable, and reviewable like anything else in the repo.
 *
 * The user's own files are the exception: they live at the project root, not
 * inside `.layers/`. A project folder should look like a project folder in a
 * file manager, and `data.csv` is a shorter, truer path than
 * `.layers/files/data.csv` for both a person and an agent globbing the tree.
 * `.layers/` holds what Layers made; the root holds what the work is about.
 *
 * This module owns every path in a project. Nothing else should join these names.
 */
export const workspacePaths = {
  root: (project: string) => join(project, LAYERS_DIR),
  manifest: (project: string) => join(project, LAYERS_DIR, PROJECT_FILE),
  gitignore: (project: string) => join(project, LAYERS_DIR, '.gitignore'),
  digest: (project: string) => join(project, LAYERS_DIR, 'digest.md'),
  conversation: (project: string) => join(project, LAYERS_DIR, 'conversation'),
  thread: (project: string) => join(project, LAYERS_DIR, 'conversation', 'thread.jsonl'),
  panels: (project: string) => join(project, LAYERS_DIR, 'panels'),
  /** The project root itself: dropped files land beside the user's own. */
  files: (project: string) => project,
  layouts: (project: string) => join(project, LAYERS_DIR, 'layouts'),
  layout: (project: string) => join(project, LAYERS_DIR, 'layouts', 'default.json'),
} as const

/**
 * The tools you build are shared; the session you had is not. Panels and layouts
 * are meant to be committed — that is the point of authoring them in-project —
 * while conversation and per-panel runtime state are local to one machine.
 */
const GITIGNORE = `# Local to this machine. Panels and layouts are meant to be committed;
# your conversation and per-panel runtime state are not.
conversation/
panels/*/state.json
`

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

/**
 * Create the `.layers/` shape. Safe to run on every open: existing files are
 * never overwritten, so a project that has diverged keeps whatever it has.
 */
export async function scaffold(project: string): Promise<void> {
  await mkdir(workspacePaths.conversation(project), { recursive: true })
  await mkdir(workspacePaths.panels(project), { recursive: true })
  await mkdir(workspacePaths.layouts(project), { recursive: true })

  const manifest = workspacePaths.manifest(project)
  if (!(await exists(manifest))) {
    const body = {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      name: basename(project),
      createdAt: new Date().toISOString(),
    }
    await writeFile(manifest, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
  }

  const gitignore = workspacePaths.gitignore(project)
  if (!(await exists(gitignore))) {
    await writeFile(gitignore, GITIGNORE, 'utf8')
  }
}

/* ---------------------------------------------------------- conversation -- */

export async function loadConversation(project: string): Promise<StoredMessage[]> {
  try {
    return parseConversation(await readFile(workspacePaths.thread(project), 'utf8'))
  } catch {
    return []
  }
}

export async function appendMessage(project: string, message: StoredMessage): Promise<void> {
  await mkdir(workspacePaths.conversation(project), { recursive: true })
  await appendFile(workspacePaths.thread(project), `${JSON.stringify(message)}\n`, 'utf8')
}

/* --------------------------------------------------------------- layout -- */

function asFrame(value: unknown): PanelPlacement | null {
  if (typeof value !== 'object' || value === null) return null
  const c = value as Record<string, unknown>
  const numbers = ['x', 'y', 'w', 'h'] as const
  if (typeof c['id'] !== 'string' || typeof c['title'] !== 'string') return null
  for (const key of numbers) {
    if (typeof c[key] !== 'number' || !Number.isFinite(c[key])) return null
  }
  return {
    id: c['id'],
    title: c['title'],
    x: c['x'] as number,
    y: c['y'] as number,
    w: c['w'] as number,
    h: c['h'] as number,
    prefW: typeof c['prefW'] === 'number' ? c['prefW'] : (c['w'] as number),
    prefH: typeof c['prefH'] === 'number' ? c['prefH'] : (c['h'] as number),
    pinned: c['pinned'] === true,
  }
}

/** Absent or malformed is not an error: a layout with nothing closed is normal. */
function asFrames(value: unknown): PanelPlacement[] {
  if (!Array.isArray(value)) return []
  return value.map(asFrame).filter((frame): frame is PanelPlacement => frame !== null)
}

export async function loadLayout(project: string): Promise<WorkspaceLayout> {
  try {
    const parsed: unknown = JSON.parse(await readFile(workspacePaths.layout(project), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return EMPTY_LAYOUT
    const record = parsed as { panels?: unknown; closed?: unknown }
    if (!Array.isArray(record.panels)) return EMPTY_LAYOUT

    const panels = asFrames(record.panels)
    const open = new Set(panels.map((frame) => frame.id))
    return {
      schemaVersion: LAYOUT_SCHEMA_VERSION,
      panels,
      // A panel cannot be both. If a hand-edited file says otherwise, open wins:
      // the visible arrangement is the one you can see and correct.
      closed: asFrames(record.closed).filter((frame) => !open.has(frame.id)),
    }
  } catch {
    return EMPTY_LAYOUT
  }
}

export async function saveLayout(project: string, layout: WorkspaceLayout): Promise<void> {
  await mkdir(workspacePaths.layouts(project), { recursive: true })
  await writeFile(
    workspacePaths.layout(project),
    `${JSON.stringify(layout, null, 2)}\n`,
    'utf8',
  )
}

/* ------------------------------------------------------------------- ipc -- */

async function requireProject(value: unknown): Promise<string> {
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new Error('project path must be a string')
  }
  if (!(await exists(workspacePaths.root(value)))) {
    throw new Error('not a Layers project')
  }
  return value
}

export function registerWorkspaceIpc(): void {
  ipcMain.handle(CONVERSATION_CHANNELS.load, async (_event, project: unknown) =>
    loadConversation(await requireProject(project)),
  )

  ipcMain.handle(LAYOUT_CHANNELS.load, async (_event, project: unknown) =>
    loadLayout(await requireProject(project)),
  )

  ipcMain.handle(LAYOUT_CHANNELS.save, async (_event, project: unknown, layout: unknown) => {
    const target = await requireProject(project)
    if (typeof layout !== 'object' || layout === null) throw new Error('malformed layout')
    const record = layout as { panels?: unknown; closed?: unknown }
    if (!Array.isArray(record.panels)) throw new Error('malformed layout')
    const panels = asFrames(record.panels)
    const open = new Set(panels.map((frame) => frame.id))
    await saveLayout(target, {
      schemaVersion: LAYOUT_SCHEMA_VERSION,
      panels,
      closed: asFrames(record.closed).filter((frame) => !open.has(frame.id)),
    })
  })

  ipcMain.handle(CONVERSATION_CHANNELS.append, async (_event, project: unknown, message: unknown) => {
    const target = await requireProject(project)
    const parsed = asMessage(message)
    if (parsed === null) throw new Error('malformed message')
    await appendMessage(target, parsed)
  })
}
