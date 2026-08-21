import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Only long enough that clipping a corner on the way somewhere else does not
 * flash the conversation out and back.
 */
const SLEEP_DELAY_MS = 120

/** Slack around the chat's edges, so the boundary is not knife-edged. */
const EDGE_PAD_PX = 8

/**
 * Whether the conversation currently has your attention.
 *
 * Hovering *sustains* attention but does not *revive* it — the asymmetry is the
 * whole point. The conversation sits over the middle of the canvas, so if hover
 * revived it, merely crossing the screen to reach a panel would summon it back.
 * Once faded, it takes a deliberate act to return: a click on the composer, or
 * sending a message.
 *
 * Reviving and sustaining are deliberately different regions. Only the composer
 * (`[data-chat-input]`) brings the history back, because that is where you go
 * when you mean to continue the conversation; clicking the transcript itself
 * cannot revive it, since while faded it is scenery you are reading past, not a
 * control. The wider chat region (`[data-chat]`) still *holds* it open, so
 * selecting a line of a reply does not dismiss the thing you are selecting
 * from.
 *
 * Attention is a state, not a decay. It is held for exactly as long as the
 * pointer is inside the chat — a cursor resting on it produces no events, and an
 * earlier version that renewed from `pointermove` faded out from under it.
 *
 * Position is compared geometrically rather than by hit-testing: the
 * conversation is deliberately transparent to the pointer so the canvas stays
 * reachable, so events over it report the canvas as their target and
 * `closest()` structurally cannot answer this.
 *
 * @param held keep it awake regardless — a reply arriving is worth reading.
 */
export function useChatAttention(held: boolean): { awake: boolean; wake: () => void } {
  const [awake, setAwake] = useState(true)
  const awakeRef = useRef(true)
  const pointer = useRef({ x: -1, y: -1 })
  // Nothing fades until you have actually done something: opening a project
  // should not blink its history away before you have touched the mouse.
  const engaged = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const heldRef = useRef(held)

  const clearTimer = useCallback((): void => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  const settle = useCallback(
    (next: boolean): void => {
      awakeRef.current = next
      setAwake(next)
    },
    [],
  )

  const pointerIn = useCallback((selector: string): boolean => {
    const { x, y } = pointer.current
    for (const area of document.querySelectorAll(selector)) {
      const rect = area.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      if (
        x >= rect.left - EDGE_PAD_PX &&
        x <= rect.right + EDGE_PAD_PX &&
        y >= rect.top - EDGE_PAD_PX &&
        y <= rect.bottom + EDGE_PAD_PX
      ) {
        return true
      }
    }
    return false
  }, [])

  /** The region that holds attention: composer and transcript alike. */
  const pointerInChat = useCallback((): boolean => pointerIn('[data-chat]'), [pointerIn])

  /** The narrower region that can bring it back: the composer only. */
  const pointerInInput = useCallback((): boolean => pointerIn('[data-chat-input]'), [pointerIn])

  const wake = useCallback((): void => {
    clearTimer()
    settle(true)
  }, [clearTimer, settle])

  /** Re-derive from current conditions. `immediate` skips the settle delay. */
  const evaluate = useCallback(
    (immediate = false): void => {
      if (heldRef.current || !engaged.current) {
        clearTimer()
        settle(true)
        return
      }

      // Hover holds it open only if it is already open.
      if (awakeRef.current && pointerInChat()) {
        clearTimer()
        return
      }
      if (!awakeRef.current) {
        clearTimer()
        return
      }

      if (immediate) {
        clearTimer()
        settle(false)
        return
      }
      if (timer.current === null) {
        timer.current = setTimeout(() => {
          timer.current = null
          settle(false)
        }, SLEEP_DELAY_MS)
      }
    },
    [clearTimer, pointerInChat, settle],
  )

  useEffect(() => {
    heldRef.current = held
    evaluate()
  }, [held, evaluate])

  useEffect(() => {
    const onPointerMove = (event: PointerEvent): void => {
      pointer.current = { x: event.clientX, y: event.clientY }
      engaged.current = true
      evaluate()
    }

    const onPointerDown = (event: PointerEvent): void => {
      pointer.current = { x: event.clientX, y: event.clientY }
      engaged.current = true
      // The deliberate act that brings it back: reaching for the composer.
      if (pointerInInput()) wake()
      // Anywhere else dismisses it at once rather than after the settle delay —
      // the intent is unambiguous. `evaluate` still spares a click that landed
      // on the transcript of an already-awake conversation.
      else evaluate(true)
    }

    document.addEventListener('pointermove', onPointerMove, { capture: true, passive: true })
    document.addEventListener('pointerdown', onPointerDown, true)

    return () => {
      document.removeEventListener('pointermove', onPointerMove, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      clearTimer()
    }
  }, [evaluate, pointerInInput, wake, clearTimer])

  return { awake, wake }
}
