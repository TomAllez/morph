/**
 * The documents a project is about (DESIGN §9, §14).
 *
 * `.layers/` holds what Layers made; the root holds what the work is about. The
 * dock lists the first half and, until the rail existed, nothing listed the
 * second — a file you dropped survived only in the sentence you typed about it.
 */

export interface DocumentNode {
  readonly name: string
  /**
   * Relative to the project root, with `/` separators on every platform.
   *
   * The same string a panel passes to `usePanelFile` and the same one that keys
   * a routing override, so it has to be stable across machines: a Windows
   * `data\x.csv` and a POSIX `data/x.csv` naming one file would make an override
   * written on one machine dangle on the other.
   */
  readonly relativePath: string
  readonly directory: boolean
  /** Zero for a directory — the size of a folder is not a thing we would mean. */
  readonly bytes: number
  readonly children: readonly DocumentNode[]
  /**
   * This directory holds more than is listed here.
   *
   * Announced rather than silent, for the reason the builder's own root listing
   * announces it: a truncated list that looks complete is how you conclude a
   * file is not there. A rail that quietly stops at 200 entries teaches you the
   * project does not contain something it does.
   */
  readonly truncated: boolean
}

/**
 * The root listing, with the root's own truncation alongside it.
 *
 * Not a `DocumentNode` for the root itself: the rail is already labelled with
 * the project, so a tree whose single top row must be expanded before anything
 * is visible costs a click for no information. But the root can be truncated
 * like any other directory, and that flag needs somewhere to live.
 */
export interface DocumentTree {
  readonly documents: readonly DocumentNode[]
  readonly truncated: boolean
}

export const EMPTY_TREE: DocumentTree = { documents: [], truncated: false }

export const DOCUMENTS_CHANNELS = {
  list: 'documents:list',
  watch: 'documents:watch',
  changed: 'documents:changed',
} as const
