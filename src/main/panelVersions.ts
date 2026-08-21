import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Version history for one panel directory (DESIGN §6).
 *
 * Deliberately free of Electron imports so the interesting behaviour — what gets
 * snapshotted, and what a rollback restores — is testable without a window.
 *
 * Snapshots are taken on *acceptance*, after the frame reports it mounted, never
 * on write: a half-typed file must never become something we could roll back to.
 */

const SOURCE = 'panel.jsx'
const VERSIONS = 'versions'

async function versionsDir(panelDir: string): Promise<string> {
  const directory = join(panelDir, VERSIONS)
  await mkdir(directory, { recursive: true })
  return directory
}

export async function versionFiles(panelDir: string): Promise<string[]> {
  try {
    const entries = await readdir(join(panelDir, VERSIONS))
    return entries.filter((name) => name.endsWith('.jsx')).sort()
  } catch {
    return []
  }
}

export async function lastGood(
  panelDir: string,
): Promise<{ readonly name: string; readonly source: string } | null> {
  const files = await versionFiles(panelDir)
  const newest = files[files.length - 1]
  if (newest === undefined) return null
  return { name: newest, source: await readFile(join(panelDir, VERSIONS, newest), 'utf8') }
}

/** Called once a version has actually mounted. */
export async function acceptVersion(panelDir: string): Promise<void> {
  const current = await readFile(join(panelDir, SOURCE), 'utf8')
  const good = await lastGood(panelDir)

  // Re-accepting an unchanged version would pile up identical snapshots — and
  // after a rollback, an unchanged re-accept is exactly what happens.
  if (good !== null && good.source === current) return

  const next = String((await versionFiles(panelDir)).length + 1).padStart(4, '0')
  await writeFile(join(await versionsDir(panelDir), `${next}.jsx`), current, 'utf8')
}

/**
 * Restore the last version that worked. Returns false when there is nothing to
 * fall back to — a panel that has never mounted keeps its error, because hiding
 * it would leave the author with nothing to fix.
 */
export async function rollbackVersion(panelDir: string): Promise<boolean> {
  const good = await lastGood(panelDir)
  if (good === null) return false

  const current = await readFile(join(panelDir, SOURCE), 'utf8')
  // Already there: writing again would retrigger the watcher forever.
  if (current === good.source) return false

  await writeFile(join(panelDir, SOURCE), good.source, 'utf8')
  return true
}
