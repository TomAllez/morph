import { ipcMain } from 'electron'
import { copyFile, mkdir, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { FILES_CHANNELS, type AttachedFile } from '../shared/files'
import { freeName, safeName } from './fileNaming'
import { workspacePaths } from './workspace'

/**
 * Copying dropped files into the project.
 *
 * Copied rather than referenced: a project should still work after the original
 * is moved, renamed, or deleted, and a panel built against a path outside the
 * project would break the moment it is opened on another machine.
 */

export async function attachFiles(project: string, paths: string[]): Promise<AttachedFile[]> {
  const directory = workspacePaths.files(project)
  await mkdir(directory, { recursive: true })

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

export function registerFilesIpc(): void {
  ipcMain.handle(FILES_CHANNELS.attach, async (_event, project: unknown, paths: unknown) => {
    if (typeof project !== 'string') throw new Error('project must be a string')
    if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string')) {
      throw new Error('paths must be strings')
    }
    return attachFiles(project, paths as string[])
  })
}
