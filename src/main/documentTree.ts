import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
// Extension-qualified because the headless tests import this module directly,
// where Node resolves the specifier itself rather than a bundler doing it.
import type { DocumentNode, DocumentTree } from '../shared/documents.ts'

/**
 * Walking a project for its documents (DESIGN §14).
 *
 * Free of Electron imports so the rules below — what a project is judged to
 * contain — are testable without a window. The caller supplies the root, so
 * `workspace.ts` remains the only module that knows the shape of a project.
 */

/**
 * Directories that are never documents: build output, dependency trees, and the
 * VCS. Shared with the builder's own root listing rather than written twice —
 * two lists of what a project is "really" made of would drift, and then the rail
 * and the builder would disagree about what is in the project.
 */
export const NOISE = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  '.next',
  'build',
  '.venv',
])

/**
 * Caps, all three of which exist because a project can be pointed at any folder
 * (§9: Layers can be aimed at a repo that already has work in it). A rail is a
 * navigation aid, and one that takes four seconds to draw over a monorepo is not
 * one. Every cap announces itself through `truncated` rather than pretending.
 */
export const MAX_DEPTH = 6
export const MAX_PER_DIRECTORY = 200
export const MAX_TOTAL = 2000

/**
 * A folder listing, ordered the way a file manager orders one: directories
 * first, then files, each alphabetical and case-insensitive.
 *
 * Sorted rather than left in `readdir` order for the same reason the builder's
 * listing is: filesystem order means the same project presents its documents
 * differently between two openings, and a row that moves is worse than one that
 * is reliably where you left it.
 */
function order(nodes: DocumentNode[]): DocumentNode[] {
  return nodes.sort((a, b) => {
    if (a.directory !== b.directory) return a.directory ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
}

/**
 * Whether a name is one the rail shows at all.
 *
 * `.layers/` is excluded by the rule this whole feature rests on — it holds what
 * Layers made, and the rail is for what the work is about. Every other dotfile
 * goes with it, because a hidden file is hidden by the same convention a file
 * manager honours, and `.env` in particular is not something to put one click
 * from an agent that reads files.
 */
function hidden(name: string): boolean {
  return name.startsWith('.') || NOISE.has(name)
}

/** Mutable budget threaded through the walk, so `MAX_TOTAL` is global not per-level. */
interface Budget {
  remaining: number
}

async function walk(
  absolute: string,
  prefix: string,
  depth: number,
  budget: Budget,
): Promise<{ children: DocumentNode[]; truncated: boolean }> {
  let entries
  try {
    entries = await readdir(absolute, { withFileTypes: true })
  } catch {
    // An unreadable directory is shown as empty rather than failing the walk: one
    // folder you lack permission on must not cost you the whole tree.
    return { children: [], truncated: false }
  }

  const visible = entries.filter((entry) => !hidden(entry.name))
  let truncated = visible.length > MAX_PER_DIRECTORY
  const children: DocumentNode[] = []

  for (const entry of visible.slice(0, MAX_PER_DIRECTORY)) {
    if (budget.remaining <= 0) {
      truncated = true
      break
    }
    budget.remaining -= 1

    const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    const target = join(absolute, entry.name)

    /**
     * A symlink is resolved to decide what it is, but never recursed into when it
     * points at a directory. A link back up the tree is a cycle, and a cycle in a
     * recursive walk is a hang — which reads to the user as the app freezing on
     * open, with nothing on screen to explain it. A symlinked *file* is a real
     * document and is kept.
     */
    let directory = entry.isDirectory()
    let bytes = 0
    if (entry.isSymbolicLink()) {
      try {
        const info = await stat(target)
        if (info.isDirectory()) continue
        directory = false
        bytes = info.size
      } catch {
        continue
      }
    } else if (!directory) {
      try {
        bytes = (await stat(target)).size
      } catch {
        // Vanished between the readdir and the stat. Skipping is honest; listing
        // it at zero bytes would be a row that opens onto nothing.
        continue
      }
    }

    if (directory) {
      // At the depth limit a directory is still listed — you can see it is there
      // — it simply is not opened. Shown as truncated, because it has contents
      // that this tree does not carry.
      const deeper =
        depth + 1 >= MAX_DEPTH
          ? { children: [], truncated: true }
          : await walk(target, relativePath, depth + 1, budget)
      children.push({
        name: entry.name,
        relativePath,
        directory: true,
        bytes: 0,
        children: order(deeper.children),
        truncated: deeper.truncated,
      })
    } else {
      children.push({
        name: entry.name,
        relativePath,
        directory: false,
        bytes,
        children: [],
        truncated: false,
      })
    }
  }

  return { children, truncated }
}

/** The project's documents, as the rail draws them. */
export async function readDocumentTree(root: string): Promise<DocumentTree> {
  const { children, truncated } = await walk(root, '', 0, { remaining: MAX_TOTAL })
  return { documents: order(children), truncated }
}
