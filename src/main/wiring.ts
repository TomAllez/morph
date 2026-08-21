import { readFile, writeFile } from 'node:fs/promises'
// Extension-qualified because the headless tests import this module directly.
import { EMPTY_WIRING, type Wiring } from '../shared/wiring.ts'

/**
 * Reading and writing `.layers/wiring.json` (DESIGN §14).
 *
 * Only the file is here. The *rule* — which panel a document opens in — is in
 * `shared/wiring.ts`, because the renderer has to answer that without a round
 * trip. Free of Electron imports so both halves stay testable, and every path
 * arrives from the caller so `workspace.ts` remains the only module that knows
 * the shape of `.layers/`.
 */

/**
 * Forgiving, like every other file an agent may be mid-write in. A malformed
 * entry is dropped rather than failing the file: losing one override beats
 * losing all of them, and the format default underneath is still there.
 */
export function parseWiring(source: string): Wiring {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch {
    return EMPTY_WIRING
  }
  if (typeof raw !== 'object' || raw === null) return EMPTY_WIRING

  const declared = (raw as Record<string, unknown>)['documents']
  if (typeof declared !== 'object' || declared === null) return EMPTY_WIRING

  const documents: Record<string, string> = {}
  for (const [path, id] of Object.entries(declared as Record<string, unknown>)) {
    // An absolute path or one climbing out of the project is not a document of
    // this project's, whatever the file says — the same rule `panelFiles.ts`
    // enforces on the read itself, applied before the path can be routed.
    if (typeof id !== 'string' || id === '') continue
    if (path === '' || path.startsWith('/') || path.split('/').includes('..')) continue
    documents[path] = id
  }
  return { documents }
}

export async function loadWiring(file: string): Promise<Wiring> {
  try {
    return parseWiring(await readFile(file, 'utf8'))
  } catch {
    // Absent is the normal state, not an error: most projects never override.
    return EMPTY_WIRING
  }
}

/**
 * Record that this document opens in this panel.
 *
 * Read-modify-write rather than a patch, so the rest of the graph survives — and
 * so this remains the only writer of the `documents` key.
 */
export async function bindDocument(
  file: string,
  relativePath: string,
  panelId: string,
): Promise<Wiring> {
  const current = await loadWiring(file)
  const next: Wiring = {
    ...current,
    documents: { ...current.documents, [relativePath]: panelId },
  }
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

