import { dialog, ipcMain, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { copyFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { DOCUMENTS_CHANNELS } from '../shared/documents'
import { FILES_CHANNELS, type AttachedFile } from '../shared/files'
import { freeName, safeName } from './fileNaming'
import { workspacePaths } from './workspace'

/**
 * Copying dropped files into the project.
 *
 * Copied rather than referenced: a project should still work after the original
 * is moved, renamed, or deleted, and a panel built against a path outside the
 * project would break the moment it is opened on another machine.
 *
 * They land at the project root, beside whatever else the work is made of, so
 * the folder reads the same in a file manager as it does to a panel.
 */

export async function attachFiles(project: string, paths: string[]): Promise<AttachedFile[]> {
  // The project root, which `openProject` has already created. Deliberately not
  // mkdir'd here: if the folder has since been deleted, the copy below should
  // fail and the drop be skipped, not silently resurrect an empty project.
  const directory = workspacePaths.files(project)

  const attached: AttachedFile[] = []
  for (const source of paths) {
    let info
    try {
      info = await stat(source)
    } catch {
      continue
    }
    // Directories are skipped rather than walked: dropping a folder should not
    // quietly pull an unbounded tree into the project.
    if (!info.isFile()) continue

    const name = await freeName(directory, safeName(source))
    const destination = join(directory, name)
    try {
      await copyFile(source, destination)
    } catch {
      continue
    }

    attached.push({
      name,
      relativePath: relative(project, destination),
      bytes: info.size,
    })
  }

  return attached
}

/**
 * The same arrival, reached by browsing instead of dragging.
 *
 * Dropping is only convenient when the file is already on screen; anything you
 * have to go and find needs a picker. Both funnel into `attachFiles`, so the
 * copy, the renaming rules and the resulting paths cannot drift apart.
 */
export async function pickFiles(
  project: string,
  parent: BrowserWindow | null,
): Promise<AttachedFile[]> {
  const options: OpenDialogOptions = {
    title: 'Add files to the project',
    // Files only, and no `openDirectory`: a folder drop is refused for the same
    // reason — picking one should not pull an unbounded tree into the project.
    properties: ['openFile', 'multiSelections'],
    buttonLabel: 'Add',
  }
  // No `defaultPath`: the OS reopens wherever you were last, which is a better
  // guess than the project folder — the point is to bring something in.
  const result =
    parent === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(parent, options)

  if (result.canceled) return []
  return attachFiles(project, result.filePaths)
}

/**
 * Both handlers copy into whatever folder they are handed, so the folder has to
 * be a project. Checked here rather than trusted: these are the only calls in
 * the app that write outside `.layers/`, and a renderer holding a stale path
 * would otherwise scatter copies into an unrelated directory.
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

export function registerFilesIpc(getWindow: () => BrowserWindow | null): void {
  /**
   * A file arriving is a document arriving, so the rail is told directly.
   *
   * Two producers on one channel, deliberately — the same arrangement
   * `panel:changed` has, and for the same reason: recursive `fs.watch` does not
   * reliably report a write into a subdirectory that appeared after the watcher
   * started, so the watcher alone is a rail that sometimes misses the file you
   * just dropped. That is the one case where being wrong is most obvious.
   */
  const announce = (attached: readonly AttachedFile[]): readonly AttachedFile[] => {
    if (attached.length > 0) getWindow()?.webContents.send(DOCUMENTS_CHANNELS.changed)
    return attached
  }

  ipcMain.handle(FILES_CHANNELS.attach, async (_event, project: unknown, paths: unknown) => {
    const target = await requireProject(project)
    if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string')) {
      throw new Error('paths must be strings')
    }
    return announce(await attachFiles(target, paths as string[]))
  })

  ipcMain.handle(FILES_CHANNELS.pick, async (_event, project: unknown) =>
    announce(await pickFiles(await requireProject(project), getWindow())),
  )
}
