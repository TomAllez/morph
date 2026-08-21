import { stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

/**
 * Naming rules for files copied into a project.
 *
 * Free of Electron imports so the rules — which decide whether a drop can
 * clobber an existing file or escape the project — are testable directly.
 */

/** Reduces a dropped path to a single safe segment. */
export function safeName(source: string): string {
  const cleaned = basename(source)
    .replace(/[/\\\0]/g, '-')
    .trim()
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'file' : cleaned
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

/**
 * `data.csv` → `data-2.csv`; never silently overwrite something already there.
 *
 * Load-bearing now that drops land at the project root: the name being taken is
 * as likely to belong to the user's own work as to an earlier drop.
 */
export async function freeName(directory: string, name: string): Promise<string> {
  if (!(await exists(join(directory, name)))) return name

  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length)
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${stem}-${String(n)}${extension}`
    if (!(await exists(join(directory, candidate)))) return candidate
  }
  return `${stem}-${String(Date.now())}${extension}`
}
