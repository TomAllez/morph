/**
 * The panel runtime boundary.
 *
 * A panel is a directory whose `panel.jsx` default-exports a React component
 * (DESIGN §3). It runs in a sandboxed frame on the `layers-panel://` scheme, so
 * it is cross-origin to the shell and can only talk through these messages.
 */

import type { PanelIcon } from './panelIcons'

export const PANEL_SCHEME = 'layers-panel'

/** Slug rules for a panel id. Enforced in main before any path is joined. */
export const PANEL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

export interface PanelDescriptor {
  readonly id: string
  readonly title: string
}

/**
 * One declaration, two projections: the shell renders it as a control, and the
 * workspace MCP server exposes it as a tool (DESIGN §3). Both reach the same
 * handler, so the two surfaces cannot drift.
 */
export interface PanelAction {
  readonly name: string
  readonly title: string
  /** Rendered control, or false for agent-only actions. */
  readonly control: { readonly as: 'button' } | { readonly as: 'select'; readonly arg: string; readonly options: readonly string[] } | false
}

export interface PanelManifest {
  readonly id: string
  readonly title: string
  /**
   * How this panel is recognised in the dock. Declared by the builder, which is
   * the only party that knows what the panel turned out to be — a title is
   * chosen before the work, an icon after it.
   *
   * Drawn from a closed set (`PANEL_ICONS`), never a free string: see
   * `panelIcons.ts` for why.
   */
  readonly icon: PanelIcon
  readonly actions: readonly PanelAction[]
  /**
   * npm packages this panel imports. Installed once into a store shared by every
   * panel, pinned to the version first resolved (DESIGN §5). Declaring it here
   * rather than inferring it from the source keeps the dependency surface
   * something you can read, diff, and review.
   */
  readonly dependencies: readonly string[]
}

/**
 * One panel as the dock sees it (DESIGN §7).
 *
 * Deliberately not `PanelSummary`: that carries the panel's whole persisted
 * state for the agent's benefit, and sending it to the renderer on every rescan
 * would push kilobytes across the bridge to draw a 16px icon.
 *
 * Note what is absent — whether the panel is *open*. The layout is the authority
 * on that and the renderer already holds it; shipping it here too would give the
 * dock two sources of truth that could disagree mid-render.
 */
export interface PanelCatalogEntry {
  readonly id: string
  readonly title: string
  readonly icon: PanelIcon
  /** False while the builder is still working — the dock shows it as pending. */
  readonly built: boolean
}

/** Frame → host. */
export type PanelOutbound =
  | { readonly type: 'ready' }
  | { readonly type: 'error'; readonly message: string }
  | { readonly type: 'state:get' }
  | { readonly type: 'state:set'; readonly patch: Record<string, unknown> }
  | { readonly type: 'file:get'; readonly path: string }
  | { readonly type: 'bytes:get'; readonly path: string }

/** Host → frame. */
export type PanelInbound =
  | { readonly type: 'state'; readonly value: Record<string, unknown> }
  | { readonly type: 'action'; readonly name: string; readonly args: Record<string, unknown> }
  | {
      readonly type: 'file'
      readonly path: string
      readonly text: string | null
      readonly error: string | null
    }
  | {
      readonly type: 'bytes'
      readonly path: string
      readonly bytes: Uint8Array | null
      readonly error: string | null
    }

export const PANEL_CHANNELS = {
  create: 'panel:create',
  list: 'panel:list',
  setProject: 'panel:setProject',
  getState: 'panel:getState',
  readFile: 'panel:readFile',
  readBytes: 'panel:readBytes',
  revise: 'panel:revise',
  transcript: 'panel:transcript',
  setState: 'panel:setState',
  changed: 'panel:changed',
  created: 'panel:created',
  manifest: 'panel:manifest',
  accept: 'panel:accept',
  rollback: 'panel:rollback',
  invoke: 'panel:invoke',
  progress: 'panel:progress',
} as const

/**
 * One thing the builder did, streamed to the panel while it works.
 *
 * Ephemeral on purpose: this is not the transcript. `transcript.jsonl` is the
 * durable record of what was asked and what came back, and filling it with
 * every Grep would bury that. These live in memory, are replaced by the next
 * build, and exist to answer one question — is it working or is it stuck?
 *
 * `at` is seconds since the build started, which is what makes the answer
 * legible: a stall shows up as a gap between steps, not as a wall of text.
 */
export interface BuildStep {
  readonly at: number
  readonly kind: 'start' | 'text' | 'tool' | 'error' | 'done'
  readonly text: string
}

export interface PanelProgress {
  readonly id: string
  readonly step: BuildStep
}

/**
 * An action invoked from outside the renderer — the workspace MCP server calling
 * what a panel declared (DESIGN §10). It takes the identical path to the frame
 * as a click on the rendered control, which is the whole point of §3: one
 * declaration, one handler, two callers.
 */
export interface PanelInvocation {
  readonly id: string
  readonly name: string
  readonly args: Record<string, unknown>
}
