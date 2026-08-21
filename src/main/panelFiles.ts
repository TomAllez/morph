import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, resolve, sep } from 'node:path'

/**
 * Reading a project file on a panel's behalf.
 *
 * The panel frame has no filesystem and no network — that is the point of the
 * sandbox. So the *host* reads, and hands the contents across the message
 * boundary. Without this the only way for a generated panel to show project
 * data is to inline it, which is slow to generate, easy to truncate, and stale
 * the moment the file changes.
 *
 * Free of Electron imports so the containment rule below is testable directly.
 */

/** Refuse anything that resolves outside the project, however it was written. */
export function resolveInsideProject(project: string, requested: string): string | null {
  if (requested.includes('\0')) return null
  if (isAbsolute(requested)) return null

  const root = resolve(project)
  const target = resolve(root, requested)
  return target === root || target.startsWith(root + sep) ? target : null
}

/** Generous for text, small enough that a stray binary cannot exhaust memory. */
export const MAX_PANEL_FILE_BYTES = 8 * 1024 * 1024

/**
 * Higher than the text limit because the shapes differ. Text is parsed into
 * something many times its own size; bytes are usually handed straight to a
 * decoder or the GPU. A 26 MB mesh is an ordinary file, not an abuse.
 */
export const MAX_PANEL_BYTES = 64 * 1024 * 1024

/** The containment check both readers share, so neither can drift from it. */
async function locate(
  project: string,
  requested: string,
  limit: number,
): Promise<{ target: string; error: null } | { target: null; error: string }> {
  const target = resolveInsideProject(project, requested)
  if (target === null) {
    return { target: null, error: `Refused: "${requested}" is outside the project.` }
  }
  try {
    const info = await stat(target)
    if (!info.isFile()) return { target: null, error: `Not a file: ${requested}` }
    if (info.size > limit) {
      return {
        target: null,
        error: `Too large: ${requested} is ${String(Math.round(info.size / 1024))} kB, limit is ${String(limit / 1024 / 1024)} MB.`,
      }
    }
    return { target, error: null }
  } catch {
    return { target: null, error: `Cannot read ${requested}` }
  }
}

export async function readProjectFile(
  project: string,
  requested: string,
): Promise<{ text: string | null; error: string | null }> {
  const found = await locate(project, requested, MAX_PANEL_FILE_BYTES)
  if (found.target === null) return { text: null, error: found.error }
  try {
    return { text: await readFile(found.target, 'utf8'), error: null }
  } catch {
    return { text: null, error: `Cannot read ${requested}` }
  }
}

/**
 * The same read, undecoded.
 *
 * Reading a binary file as utf8 does not fail — it *succeeds*, replacing every
 * byte that is not valid utf8 with U+FFFD. So a mesh or an image comes back
 * looking like a string and behaving like garbage, and the panel that parses it
 * fails somewhere far away from the cause. Anything not known to be text has to
 * come through here.
 */
export async function readProjectBytes(
  project: string,
  requested: string,
): Promise<{ bytes: Uint8Array | null; error: string | null }> {
  const found = await locate(project, requested, MAX_PANEL_BYTES)
  if (found.target === null) return { bytes: null, error: found.error }
  try {
    // Copied out of Node's pooled buffer: `readFile` can hand back a view into a
    // shared allocation, and the panel is given `.buffer` to build views on.
    return { bytes: new Uint8Array(await readFile(found.target)), error: null }
  } catch {
    return { bytes: null, error: `Cannot read ${requested}` }
  }
}
