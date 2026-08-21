import { watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import { ipcMain, type BrowserWindow } from 'electron'
import { DOCUMENTS_CHANNELS, EMPTY_TREE } from '../shared/documents'
import { PANEL_ID_PATTERN } from '../shared/panel'
import { EMPTY_WIRING, WIRING_CHANNELS } from '../shared/wiring'
import { readDocumentTree } from './documentTree'
import { bindDocument, loadWiring } from './wiring'
import { workspacePaths } from './workspace'

/**
 * Serving the document rail, and keeping it current (DESIGN §14).
 *
 * The walk itself is in `documentTree.ts`, free of Electron so it stays testable;
 * this module is the part that needs a window.
 */

/**
 * Both handlers read a folder the renderer named, so the folder has to be a
 * project. Checked here rather than trusted, the same way `files.ts` and
 * `workspace.ts` each check for themselves: a renderer holding a stale path
 * would otherwise have the rail enumerate an unrelated directory.
 */
async function requireProject(value: unknown): Promise<string> {
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new Error('project path must be a string')
  }
  try {
    if ((await stat(workspacePaths.root(value))).isDirectory()) return value
  } catch {
    /* Fall through to the same refusal as a path that is not a project. */
  }
  throw new Error('not a Layers project')
}

let watcher: FSWatcher | null = null
let pending: NodeJS.Timeout | null = null

/**
 * A separate watcher from the panel one, which cannot be reused: it watches
 * `.layers/panels`, filters to `*.jsx` and `manifest.json`, and reports a panel
 * *id* rather than a path. Documents are the other half of §9's rule and live in
 * the other half of the project.
 *
 * Debounced, because a `git checkout` or an `npm install` is thousands of events
 * and the rail only ever wants to know "something changed, re-read". Coalescing
 * here rather than in the renderer keeps that off the bridge entirely.
 */
const SETTLE_MS = 150

function watchDocuments(project: string, notify: () => void): void {
  watcher?.close()
  if (pending !== null) clearTimeout(pending)
  pending = null
  try {
    watcher = watch(workspacePaths.files(project), { recursive: true }, (_event, filename) => {
      // Everything Layers writes lands under `.layers/` — conversation lines,
      // panel state, logs — and it writes constantly. Without this the rail would
      // re-read the whole tree on every streamed token.
      if (filename !== null && filename.split(/[/\\]/)[0] === '.layers') return
      if (pending !== null) clearTimeout(pending)
      pending = setTimeout(notify, SETTLE_MS)
    })
  } catch {
    // No watcher is a rail that is merely stale, not a broken one: it still
    // re-reads whenever a project opens or a file is attached.
    watcher = null
  }
}

export function registerDocumentsIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(DOCUMENTS_CHANNELS.list, async (_event, project: unknown) => {
    try {
      return await readDocumentTree(workspacePaths.files(await requireProject(project)))
    } catch {
      // An empty rail rather than a rejected promise: this is drawn on every
      // project open, and a folder that lost its `.layers/` while open should
      // leave the rail blank, not put an unhandled rejection in the console.
      return EMPTY_TREE
    }
  })

  ipcMain.handle(DOCUMENTS_CHANNELS.watch, async (_event, project: unknown) => {
    const target = await requireProject(project)
    watchDocuments(target, () => {
      getWindow()?.webContents.send(DOCUMENTS_CHANNELS.changed)
    })
  })

  ipcMain.handle(WIRING_CHANNELS.load, async (_event, project: unknown) => {
    try {
      return await loadWiring(workspacePaths.wiring(await requireProject(project)))
    } catch {
      return EMPTY_WIRING
    }
  })

  ipcMain.handle(
    WIRING_CHANNELS.bindDocument,
    async (_event, project: unknown, relativePath: unknown, panelId: unknown) => {
      const target = await requireProject(project)
      // Validated before it is written, not when it is read back: this file
      // commits, so a malformed entry is something a colleague inherits.
      if (typeof relativePath !== 'string' || relativePath === '' || relativePath.includes('\0')) {
        throw new Error('document path must be a string')
      }
      if (relativePath.startsWith('/') || relativePath.split('/').includes('..')) {
        throw new Error('document path must be inside the project')
      }
      if (typeof panelId !== 'string' || !PANEL_ID_PATTERN.test(panelId)) {
        throw new Error('panel id is not a panel id')
      }
      return bindDocument(workspacePaths.wiring(target), relativePath, panelId)
    },
  )
}
