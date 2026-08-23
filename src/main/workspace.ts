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
import {
  LAYERS_DIR,
  PROJECT_CHANNELS,
  PROJECT_FILE,
  PROJECT_SCHEMA_VERSION,
  type ProjectDataSummary,
} from '../shared/project'
import { clearProjectData, rotateConversation, type ProjectData } from './projectData'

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
  /**
   * What a later session must not have to be told again (§20). Committed:
   * this is knowledge, not the session you had.
   */
  memory: (project: string) => join(project, LAYERS_DIR, 'memory.md'),
  /**
   * The page memory absorbed. Still read *once*, to become the new page's
   * preamble, so a project that wrote one does not lose it.
   */
  digest: (project: string) => join(project, LAYERS_DIR, 'digest.md'),
  conversation: (project: string) => join(project, LAYERS_DIR, 'conversation'),
  thread: (project: string) => join(project, LAYERS_DIR, 'conversation', 'thread.jsonl'),
  /** Threads rotated aside by "new conversation" — inside the gitignored dir. */
  archive: (project: string) => join(project, LAYERS_DIR, 'conversation', 'archive'),
  panels: (project: string) => join(project, LAYERS_DIR, 'panels'),
  /** The project root itself: dropped files land beside the user's own. */
  files: (project: string) => project,
  layouts: (project: string) => join(project, LAYERS_DIR, 'layouts'),
  layout: (project: string) => join(project, LAYERS_DIR, 'layouts', 'default.json'),
  /**
   * The binding graph (DESIGN §14) — and today, the document routing someone
   * chose by hand. Beside `panels/` rather than inside `layouts/`: layouts are
   * per-arrangement and there may be several, while what a document opens in is a
   * property of the panel set, so two arrangements of one project must not be
   * able to disagree about it.
   */
  wiring: (project: string) => join(project, LAYERS_DIR, 'wiring.json'),
} as const

/**
 * The tools you build are shared; the session you had is not. Panels and layouts
 * are meant to be committed — that is the point of authoring them in-project —
 * while conversation and per-panel runtime state are local to one machine.
 *
 * `transcript.jsonl` and `session.json` are on the local side, which §10 always
 * said and this list did not. `session.json` in particular stopped being a
 * pointer when a second provider arrived: for a backend with no session of its
 * own it holds the entire build conversation, which is captured data by any
 * reading of §3 and not something to push to a team repo.
 */
const GITIGNORE = `# Local to this machine. Panels and layouts are meant to be committed;
# your conversation and per-panel runtime state are not.
conversation/
panels/*/state.json
panels/*/log.jsonl
panels/*/steps.jsonl
panels/*/authored.json
panels/*/transcript.jsonl
panels/*/session.json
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

  await ensureGitignore(workspacePaths.gitignore(project))
}

/**
 * The ignore list, kept current without overwriting it.
 *
 * A project scaffolded before a new machine-local file existed would otherwise
 * never learn to ignore it — and the failure is silent and in the wrong
 * direction: someone commits their build steps and finds out from a diff. So
 * missing lines are appended and everything already there is left alone,
 * including whatever the user added.
 */
async function ensureGitignore(path: string): Promise<void> {
  let existing: string
  try {
    existing = await readFile(path, 'utf8')
  } catch {
    await writeFile(path, GITIGNORE, 'utf8')
    return
  }
  const present = new Set(existing.split('\n').map((line) => line.trim()))
  const missing = GITIGNORE.split('\n').filter(
    (line) => line !== '' && !line.startsWith('#') && !present.has(line),
  )
  if (missing.length === 0) return
  const separator = existing === '' || existing.endsWith('\n') ? '' : '\n'
  await writeFile(path, `${existing}${separator}${missing.join('\n')}\n`, 'utf8')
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

/* --------------------------------------------------------- clearing out -- */

/** The paths `projectData.ts` operates on, joined in the one place that may. */
function projectData(project: string): ProjectData {
  return {
    thread: workspacePaths.thread(project),
    archive: workspacePaths.archive(project),
    conversation: workspacePaths.conversation(project),
    panels: workspacePaths.panels(project),
    layouts: workspacePaths.layouts(project),
    digest: workspacePaths.digest(project),
    memory: workspacePaths.memory(project),
  }
}

/**
 * Empty the project, then rebuild the empty shape.
 *
 * Panels, transcripts, versions, conversation, layouts and digest go; the
 * project itself survives and is immediately usable — which is the whole point
 * of the operation, as against deleting a folder. `scaffold` is what recreates
 * the directories, so a reset project and a freshly opened one are the same
 * thing by construction rather than by two functions agreeing.
 */
async function resetProject(project: string): Promise<ProjectDataSummary> {
  const cleared = await clearProjectData(projectData(project))
  await scaffold(project)
  return cleared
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

/**
 * What has to happen elsewhere when a conversation ends.
 *
 * Passed in rather than imported: `agent.ts` already imports this module, and
 * calling back into it would make the cycle. It also states the dependency the
 * right way round — clearing files is this module's job, and forgetting the
 * session that was about them is not.
 */
export interface WorkspaceHooks {
  /**
   * Drop the provider's session for a project, and abort any turn in flight.
   *
   * Load-bearing, not tidiness: the session is resumed by id on every turn, so
   * a thread cleared on disk while the session survived would leave an agent
   * that still remembers everything you just cleared — and says so.
   */
  readonly forgetSession: (project: string) => void
}

export function registerWorkspaceIpc(hooks: WorkspaceHooks): void {
  ipcMain.handle(CONVERSATION_CHANNELS.load, async (_event, project: unknown) =>
    loadConversation(await requireProject(project)),
  )

  ipcMain.handle(CONVERSATION_CHANNELS.startNew, async (_event, project: unknown) => {
    const target = await requireProject(project)
    hooks.forgetSession(target)
    return rotateConversation(projectData(target), new Date())
  })

  /**
   * Handled here rather than in `projects.ts` because this module owns every
   * path inside a project, and that is the whole of what the operation is.
   */
  ipcMain.handle(PROJECT_CHANNELS.reset, async (_event, project: unknown) => {
    const target = await requireProject(project)
    hooks.forgetSession(target)
    // A build already running writes to a directory this is deleting, and will
    // recreate it if it survives long enough to checkpoint. Rare — it needs a
    // reset mid-build — and the result is truthful rather than corrupt: a panel
    // that appears is one that really was being built. Cancelling builders is
    // its own piece of work.
    return resetProject(target)
  })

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
