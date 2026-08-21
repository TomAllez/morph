import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
// Extension-qualified because this module is also run directly by the headless
// tests, where Node resolves the specifier itself rather than a bundler doing it.
import { PANEL_ID_PATTERN, type PanelManifest } from '../shared/panel.ts'
import { readManifest } from './panelManifest.ts'

/**
 * What is on the canvas right now, for the workspace MCP server (DESIGN §10).
 *
 * Derived by scanning the panels directory rather than kept in an index, for the
 * same reason the library catalog is (§8): a scan cannot drift from what is
 * actually there, and an index eventually does. The cost is a directory read per
 * question, which is nothing next to a model round-trip.
 *
 * Free of Electron imports so it stays testable headlessly.
 */

export interface PanelSummary extends PanelManifest {
  /** False while the builder is still working — the placeholder is what shows. */
  readonly built: boolean
  /**
   * On the canvas right now, as opposed to merely existing on disk.
   *
   * Load-bearing for the agent: a closed panel has no frame, so an action call
   * lands nowhere. Before this existed the agent was told every panel was
   * present and `call_panel_action` reported success into the void.
   */
  readonly open: boolean
  readonly state: Record<string, unknown>
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * A panel is "built" once its source is something other than the placeholder the
 * shell wrote to hold its place. Detected by size rather than by tracking build
 * status in memory, so it survives a restart mid-build and answers correctly for
 * panels this process never created.
 */
const PLACEHOLDER_MARKER = 'Building…'

/**
 * `open` is passed in rather than read here so this module keeps knowing only
 * about the panels directory. Which panels are on the canvas is the layout's
 * business, and the layout lives somewhere else entirely.
 */
export async function listPanels(
  panelsDir: string,
  openIds: ReadonlySet<string> = new Set(),
): Promise<PanelSummary[]> {
  let entries: string[]
  try {
    entries = (await readdir(panelsDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && PANEL_ID_PATTERN.test(entry.name))
      .map((entry) => entry.name)
  } catch {
    return []
  }

  const summaries = await Promise.all(
    entries.map(async (id): Promise<PanelSummary | null> => {
      const dir = join(panelsDir, id)
      let source: string
      try {
        source = await readFile(join(dir, 'panel.jsx'), 'utf8')
      } catch {
        // A directory without source is not a panel — a half-created one, or
        // something else that happens to live here.
        return null
      }
      const manifest = await readManifest(dir, id)
      return {
        ...manifest,
        built: !source.includes(PLACEHOLDER_MARKER),
        open: openIds.has(id),
        state: await readJson(join(dir, 'state.json')),
      }
    }),
  )

  return summaries
    .filter((summary): summary is PanelSummary => summary !== null)
    .sort((a, b) => a.id.localeCompare(b.id))
}
