// Type-only, and deliberately: every value this module needs is defined here, so
// nothing in it is imported at runtime. That is what lets the headless tests load
// this file directly — Node resolves specifiers itself and would need an
// extension on a value import, which the renderer's config forbids.
import type { PanelManifest } from './panel'

/**
 * The binding graph, as far as it is built (DESIGN §14) — and the rule that
 * decides which panel a double-click opens.
 *
 * Today the graph holds one thing: which panel a particular document opens in,
 * when someone said so explicitly. The rest of §14's output → input graph lands
 * with M4 and shares this file, which is why the shape is a record under a key
 * rather than the bare map it could be.
 *
 * Shared rather than main-side because both ends need the *rule*: main writes the
 * file, and the renderer is what has to answer "where does this double-click go"
 * without a round trip. Only the reading and writing of the file is main's, and
 * that lives in `main/wiring.ts`.
 */

export interface Wiring {
  /**
   * Project-relative document path → panel id. **Overrides only.**
   *
   * Deliberately not a row per document ever opened. That would be an index, and
   * §8's dock is crawled rather than accumulated for exactly this reason: an
   * index drifts. It dangles when a file is renamed, it grows without bound, and
   * because it commits (§9) a colleague's clone inherits routing for files that
   * were never committed alongside it. The format default is derived from the
   * manifests instead, and this file records only what a person chose — which is
   * also the thing they will later want to change.
   */
  readonly documents: Readonly<Record<string, string>>
}

export const EMPTY_WIRING: Wiring = { documents: {} }

export const WIRING_CHANNELS = {
  load: 'wiring:load',
  bindDocument: 'wiring:bindDocument',
} as const

/**
 * Where a panel's current document is remembered, inside its own `state.json`.
 *
 * `state.json` because it is machine-local and already gitignored: the file you
 * happened to be reading is not a team fact, and a committed layout is the wrong
 * place for it. The `@` prefix marks it as the host's rather than the panel's —
 * a panel's own keys come from `usePanelState`, and no author writes this one.
 */
export const DOCUMENT_STATE_KEY = '@document'

/** The input the document rail routes through. The only one supplied today. */
export const DOCUMENT_INPUT = 'document'

/**
 * The extension a document routes on: lowercased, dot-led, empty if none.
 *
 * Here rather than beside `DocumentNode` because this is not a fact about a file,
 * it is the *routing key* — the one string compared against what a panel declared
 * it accepts. Keeping it next to the comparison is what stops the two from
 * drifting apart on a detail like case.
 */
export function extensionOf(relativePath: string): string {
  const name = relativePath.slice(relativePath.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  // `> 0` rather than `>= 0`: a leading dot is a hidden file, not an extension,
  // so `.gitignore` has none rather than having `.gitignore` as one.
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/** Whether a panel declares it can open this kind of document. */
export function accepts(manifest: PanelManifest, relativePath: string): boolean {
  const extension = extensionOf(relativePath)
  if (extension === '') return false
  return manifest.inputs.some(
    (input) => input.name === DOCUMENT_INPUT && input.accepts.includes(extension),
  )
}

/**
 * The panel a double-click should open, or null for "nobody yet — go ask".
 *
 * The order is the whole design (§14):
 *
 * 1. An **override** wins, because someone said so. Checked against the panels
 *    that actually exist, so an override naming a deleted panel falls through
 *    rather than opening nothing — a dangling entry is a stale decision, not a
 *    veto on every other route.
 * 2. A panel **declaring the format**. No binding is written: a builder's `*.csv`
 *    is a claim about what its panel can do, not a person's decision about where
 *    their documents go, and letting the first silently become the second is how
 *    a coin flip turns into a committed fact.
 * 3. Otherwise **null**, which the shell turns into an unsent ask.
 *
 * `recency` breaks a tie between two claimants, most-recently-used first, for the
 * same reason an OS does it: `*.csv` against `*.csv` is a tie by construction, so
 * there is no principled answer, and the honest fallback is "the one you last
 * used" with the rest offered under "Open with…".
 */
export function resolveDocument(
  wiring: Wiring,
  manifests: readonly PanelManifest[],
  relativePath: string,
  recency: readonly string[] = [],
): string | null {
  const override = wiring.documents[relativePath]
  if (override !== undefined && manifests.some((manifest) => manifest.id === override)) {
    return override
  }

  const claimants = manifests.filter((manifest) => accepts(manifest, relativePath))
  if (claimants.length === 0) return null

  const rank = (id: string): number => {
    const at = recency.indexOf(id)
    return at === -1 ? Number.MAX_SAFE_INTEGER : at
  }
  // Ties fall back to the id, so two never-used claimants resolve the same way
  // twice running: a route that changes between two clicks is worse than one
  // that is merely arbitrary.
  return (
    [...claimants].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))[0]?.id ??
    null
  )
}
