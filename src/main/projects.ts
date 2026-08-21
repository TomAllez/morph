import { app, dialog, ipcMain, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { scaffold, workspacePaths } from './workspace'
import type { Stats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LAYERS_DIR,
  PROJECT_CHANNELS,
  type Project,
  type ProjectTarget,
  type Resolution,
  type Suggestion,
} from '../shared/project'

const RECENTS_LIMIT = 10
const MAX_SUGGESTIONS = 7

/* ------------------------------------------------------------------ paths -- */

/**
 * Tolerate the ways a path actually arrives: pasted with quotes, dragged from a
 * file manager as a `file://` URL, or copied from a shell with escaped spaces.
 */
function normalizeInput(raw: string): string {
  let value = raw.trim()

  const quoted =
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  if (quoted && value.length >= 2) value = value.slice(1, -1)

  if (value.startsWith('file://')) {
    try {
      value = fileURLToPath(value)
    } catch {
      /* Not a usable URL; fall through and treat it as a plain path. */
    }
  }

  return value.replace(/\\ /g, ' ').trim()
}

/** Expand `~`, and treat bare relative paths as relative to home. */
function expandPath(raw: string): string {
  const value = normalizeInput(raw)
  if (value === '') return ''
  if (value === '~') return homedir()

  const expanded = value.startsWith(`~/`) ? join(homedir(), value.slice(2)) : value
  return isAbsolute(expanded) ? resolvePath(expanded) : resolvePath(homedir(), expanded)
}

/** Render an absolute path back with `~` for display. */
function displayPath(absolute: string): string {
  const home = homedir()
  return absolute === home || absolute.startsWith(`${home}/`)
    ? `~${absolute.slice(home.length)}`
    : absolute
}

async function statOrNull(target: string): Promise<Stats | null> {
  try {
    return await stat(target)
  } catch {
    return null
  }
}

async function isDirectory(target: string): Promise<boolean> {
  return (await statOrNull(target))?.isDirectory() === true
}

/* -------------------------------------------------------------- classify -- */

async function readProjectName(folder: string): Promise<string> {
  try {
    const raw = await readFile(workspacePaths.manifest(folder), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && 'name' in parsed) {
      const { name } = parsed as { name?: unknown }
      if (typeof name === 'string' && name.trim() !== '') return name
    }
  } catch {
    /* Missing or malformed manifest: the folder name is a fine fallback. */
  }
  return basename(folder)
}

async function classify(resolved: string): Promise<ProjectTarget> {
  if (resolved === '') return { action: 'idle' }

  const info = await statOrNull(resolved)

  if (info === null) {
    // Only offer to create when the parent already exists — a typo deep in a
    // path should read as a mistake, not as an invitation to build a tree.
    const parent = dirname(resolved)
    if (await isDirectory(parent)) {
      return { action: 'create', path: resolved, name: basename(resolved) }
    }
    return { action: 'error', message: `No such folder: ${displayPath(parent)}` }
  }

  if (!info.isDirectory()) {
    return { action: 'error', message: 'That is a file, not a folder' }
  }

  if (await isDirectory(join(resolved, LAYERS_DIR))) {
    return { action: 'open', path: resolved, name: await readProjectName(resolved) }
  }

  let entries = 0
  try {
    entries = (await readdir(resolved)).length
  } catch {
    return { action: 'error', message: `Cannot read ${displayPath(resolved)}` }
  }

  return {
    action: 'link',
    path: resolved,
    name: basename(resolved),
    entries,
    isGitRepo: await isDirectory(join(resolved, '.git')),
  }
}

/** Directory completions for the last path segment being typed. */
async function suggest(raw: string, resolved: string): Promise<Suggestion[]> {
  if (resolved === '') return []

  const typed = normalizeInput(raw)
  const listingChildren = typed.endsWith('/')
  const directory = listingChildren ? resolved : dirname(resolved)
  const prefix = listingChildren ? '' : basename(resolved).toLowerCase()

  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return []
  }

  return entries
    .filter((entry) => entry.isDirectory())
    .filter((entry) => !entry.name.startsWith('.') || prefix.startsWith('.'))
    .filter((entry) => entry.name.toLowerCase().startsWith(prefix))
    .map((entry) => join(directory, entry.name))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_SUGGESTIONS)
    .map((absolute) => ({ path: absolute, label: displayPath(absolute) }))
}

async function resolveInput(raw: string): Promise<Resolution> {
  const resolved = expandPath(raw)
  const [target, suggestions] = await Promise.all([classify(resolved), suggest(raw, resolved)])
  return { input: raw, resolved, target, suggestions }
}

/* --------------------------------------------------------------- recents -- */

function recentsFile(): string {
  return join(app.getPath('userData'), 'recents.json')
}

function isProject(value: unknown): value is Project {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate['path'] === 'string' && typeof candidate['name'] === 'string'
}

async function readRecents(): Promise<Project[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(recentsFile(), 'utf8'))
    return Array.isArray(parsed) ? parsed.filter(isProject) : []
  } catch {
    return []
  }
}

/** Recents minus any project whose folder has since moved or been deleted. */
async function liveRecents(): Promise<Project[]> {
  const stored = await readRecents()
  const checks = await Promise.all(
    stored.map(async (entry) => isDirectory(join(entry.path, LAYERS_DIR))),
  )
  // displayPath is recomputed rather than trusted: home can differ between runs.
  return stored
    .filter((_, index) => checks[index] === true)
    .map((entry) => ({ ...entry, displayPath: displayPath(entry.path) }))
}

async function remember(project: Project): Promise<void> {
  const rest = (await readRecents()).filter((entry) => entry.path !== project.path)
  const next = [project, ...rest].slice(0, RECENTS_LIMIT)
  try {
    await writeFile(recentsFile(), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  } catch {
    /* Recents are a convenience; never fail an open over them. */
  }
}

/* ------------------------------------------------------------------ open -- */

async function openProject(rawPath: string): Promise<Project> {
  const resolved = expandPath(rawPath)
  if (resolved === '') throw new Error('No folder given')

  const info = await statOrNull(resolved)

  if (info === null) {
    const parent = dirname(resolved)
    if (!(await isDirectory(parent))) {
      throw new Error(`Cannot create ${displayPath(resolved)}: ${displayPath(parent)} does not exist`)
    }
    await mkdir(resolved)
  } else if (!info.isDirectory()) {
    throw new Error(`${displayPath(resolved)} is a file, not a folder`)
  }

  // Creating `.layers/` is what turns a folder into a project. Idempotent, so
  // reopening an existing project repairs a partial tree without touching files.
  await scaffold(resolved)

  const project: Project = {
    path: resolved,
    name: await readProjectName(resolved),
    displayPath: displayPath(resolved),
    lastOpenedAt: new Date().toISOString(),
  }
  await remember(project)
  return project
}

/* ------------------------------------------------------------------- ipc -- */

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`)
  if (value.includes('\0')) throw new Error(`${label} contains an invalid character`)
  return value
}

export function registerProjectIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(PROJECT_CHANNELS.resolve, async (_event, input: unknown) =>
    resolveInput(requireString(input, 'input')),
  )

  ipcMain.handle(PROJECT_CHANNELS.open, async (_event, path: unknown) =>
    openProject(requireString(path, 'path')),
  )

  ipcMain.handle(PROJECT_CHANNELS.recents, async () => liveRecents())

  ipcMain.handle(PROJECT_CHANNELS.lastOpened, async () => (await liveRecents())[0] ?? null)

  ipcMain.handle(PROJECT_CHANNELS.browse, async (): Promise<Resolution | null> => {
    const parent = getWindow()
    const options: OpenDialogOptions = {
      title: 'Choose a project folder',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Use folder',
    }
    const result =
      parent === null
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(parent, options)

    const chosen = result.filePaths[0]
    if (result.canceled || chosen === undefined) return null

    // Deliberately resolved rather than opened: picking a folder fills the
    // composer and shows the verb, so linking never writes without confirmation.
    return resolveInput(chosen)
  })
}
