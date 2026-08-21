/**
 * Workspace layout (DESIGN §7).
 *
 * Panels live on a canvas rather than in a tiling grid: they are open-ended in
 * what they paint, so they need open-ended shapes. Placement is automatic until
 * you touch a panel — from then on it is `pinned`, and the engine arranges
 * around it instead of over it.
 */

/** Canvas snapping unit. Matches `--dot-gap`, which is set from this value. */
export const GRID = 22

export interface PanelPlacement {
  readonly id: string
  readonly title: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  /**
   * The size the panel wants. Kept apart from `w`/`h` so a panel that had to
   * shrink into a crowded canvas can grow back when room appears. Will come
   * from the panel manifest once the contract lands (DESIGN §3).
   */
  readonly prefW: number
  readonly prefH: number
  /** Set once the user moves or resizes it. Pinned frames are never auto-moved. */
  readonly pinned: boolean
}

export interface WorkspaceLayout {
  readonly schemaVersion: number
  /** On the canvas now. The engine only ever sees these. */
  readonly panels: readonly PanelPlacement[]
  /**
   * Closed, but remembered.
   *
   * Closing a panel does not delete it — the directory, its state and its
   * transcript all survive, so the only thing at risk is the arrangement you
   * chose for it. Keeping the placement here is what makes reopening restore a
   * panel *where you put it* rather than wherever the engine next finds room,
   * which is DESIGN §7's "user overrides are permanent" applied across a close.
   *
   * Kept as a separate list rather than an `open` flag on `PanelPlacement` so
   * that every consumer of `panels` — place, reflow, clamp, the docked test —
   * keeps meaning exactly what it meant before, and a closed panel cannot
   * accidentally take part in collision detection.
   */
  readonly closed: readonly PanelPlacement[]
}

/** 2 added `closed`. A v1 file still loads; it simply had nothing closed. */
export const LAYOUT_SCHEMA_VERSION = 2

export const EMPTY_LAYOUT: WorkspaceLayout = {
  schemaVersion: LAYOUT_SCHEMA_VERSION,
  panels: [],
  closed: [],
}

export const LAYOUT_CHANNELS = {
  load: 'layout:load',
  save: 'layout:save',
} as const
