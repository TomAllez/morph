import { GRID, type PanelPlacement } from '@shared/layout'

export interface Rect {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export interface Size {
  readonly w: number
  readonly h: number
}

export interface PanelHints {
  readonly minW: number
  readonly minH: number
  readonly prefW: number
  readonly prefH: number
}

export const DEFAULT_HINTS: PanelHints = { minW: 220, minH: 132, prefW: 418, prefH: 286 }

/** Breathing room from the canvas edge, and between panels. */
const MARGIN = GRID * 2
const GAP = GRID

export const snap = (value: number): number => Math.round(value / GRID) * GRID

function overlaps(a: Rect, b: Rect, gap: number): boolean {
  return (
    a.x < b.x + b.w + gap &&
    a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap &&
    a.y + a.h + gap > b.y
  )
}

function clampSize(hints: PanelHints, viewport: Size): Size {
  const maxW = Math.max(hints.minW, viewport.w - MARGIN * 2)
  const maxH = Math.max(hints.minH, viewport.h - MARGIN * 2)
  return {
    w: snap(Math.max(hints.minW, Math.min(hints.prefW, maxW))),
    h: snap(Math.max(hints.minH, Math.min(hints.prefH, maxH))),
  }
}

/**
 * First free spot in reading order — left to right, top to bottom.
 *
 * Deliberately boring: a predictable rule you can learn beats a clever one you
 * cannot anticipate, and anticipation is the whole point of not moving things
 * under someone's cursor. `reserved` carries obstacles that are not panels —
 * the chat column is one, so nothing is ever placed underneath it.
 */
export function place(
  occupied: readonly Rect[],
  reserved: readonly Rect[],
  hints: PanelHints,
  viewport: Size,
): Rect {
  const obstacles = [...occupied, ...reserved]
  const preferred = clampSize(hints, viewport)

  const scan = (w: number, h: number): Rect | null => {
    for (let y = MARGIN; y + h <= viewport.h - MARGIN; y += GRID) {
      for (let x = MARGIN; x + w <= viewport.w - MARGIN; x += GRID) {
        const candidate: Rect = { x, y, w, h }
        if (!obstacles.some((obstacle) => overlaps(candidate, obstacle, GAP))) return candidate
      }
    }
    return null
  }

  // Prefer a smaller panel over a hidden one. A crowded canvas should tighten
  // up rather than start stacking things on top of each other.
  for (const scale of [1, 0.8, 0.65, 0.5]) {
    const w = snap(Math.max(hints.minW, preferred.w * scale))
    const h = snap(Math.max(hints.minH, preferred.h * scale))
    const spot = scan(w, h)
    if (spot !== null) return spot
  }

  const minimum = scan(snap(hints.minW), snap(hints.minH))
  if (minimum !== null) return minimum

  // Genuinely full: cascade at minimum size so the newcomer is still reachable.
  const step = snap(GRID * (occupied.length % 8))
  return {
    x: MARGIN + step,
    y: MARGIN + step,
    w: snap(hints.minW),
    h: snap(hints.minH),
  }
}

/** Keep a frame inside the canvas without resizing it, for window shrinks. */
export function clampToViewport(frame: PanelPlacement, viewport: Size): PanelPlacement {
  const w = Math.min(frame.w, Math.max(GRID * 4, viewport.w - MARGIN))
  const h = Math.min(frame.h, Math.max(GRID * 3, viewport.h - MARGIN))
  const x = Math.max(0, Math.min(frame.x, viewport.w - w))
  const y = Math.max(0, Math.min(frame.y, viewport.h - h))
  if (x === frame.x && y === frame.y && w === frame.w && h === frame.h) return frame
  return { ...frame, x: snap(x), y: snap(y), w: snap(w), h: snap(h) }
}

/**
 * Re-place only what the user has not claimed. Pinned frames keep their exact
 * position — they are merely clamped back into view if the window shrank past
 * them, because a panel you cannot reach is worse than one that moved.
 */
export function reflow(
  panels: readonly PanelPlacement[],
  reserved: readonly Rect[],
  viewport: Size,
): PanelPlacement[] {
  if (viewport.w === 0 || viewport.h === 0) return [...panels]

  const settled: PanelPlacement[] = []
  const occupied: Rect[] = []

  for (const panel of panels) {
    if (panel.pinned) {
      const clamped = clampToViewport(panel, viewport)
      settled.push(clamped)
      occupied.push(clamped)
    }
  }

  for (const panel of panels) {
    if (panel.pinned) continue
    const spot = place(
      occupied,
      reserved,
      { ...DEFAULT_HINTS, prefW: panel.prefW, prefH: panel.prefH },
      viewport,
    )
    const placed: PanelPlacement = { ...panel, ...spot }
    settled.push(placed)
    occupied.push(spot)
  }

  // Restore the caller's ordering so React keys and z-order stay stable.
  const byId = new Map(settled.map((frame) => [frame.id, frame]))
  return panels.map((panel) => byId.get(panel.id) ?? panel)
}
