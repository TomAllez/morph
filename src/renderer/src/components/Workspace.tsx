import { useEffect, type ReactNode, type RefObject } from 'react'
import { GRID } from '@shared/layout'

interface WorkspaceProps {
  /** Composer sits centred when false, settles to the bottom when true. */
  readonly docked: boolean
  /** Fills the region above the composer. Scrolling, if any, is its own. */
  readonly above: ReactNode
  /** Absolutely positioned panels, drawn on the canvas beneath the chat. */
  readonly panels: ReactNode
  /**
   * The panel dock, pinned to the left edge. Outside the canvas div so it is not
   * measured as space panels may be placed into — it is how you get back to a
   * panel, which must not require dismissing the chat first.
   */
  readonly dock?: ReactNode
  /**
   * The document rail, pinned to the right edge. Outside the canvas div for the
   * same reason as the dock: it is navigation, not content, so it must not be
   * measured as space a panel could be placed into — that would re-flow an
   * arrangement you chose merely because you opened a file list (DESIGN §8).
   */
  readonly rail?: ReactNode
  readonly canvasRef: RefObject<HTMLDivElement | null>
  readonly chatRef: RefObject<HTMLDivElement | null>
  readonly children: ReactNode
}

export function Workspace({
  docked,
  above,
  panels,
  dock,
  rail,
  canvasRef,
  chatRef,
  children,
}: WorkspaceProps): React.JSX.Element {
  // The dot grid *is* the snapping grid, so it is driven by the same constant.
  useEffect(() => {
    document.documentElement.style.setProperty('--dot-gap', `${String(GRID)}px`)
  }, [])

  return (
    <div className="relative h-full overflow-hidden bg-canvas text-ink">
      <div aria-hidden className="dot-grid dot-fade pointer-events-none absolute inset-0" />

      <div ref={canvasRef} className="absolute inset-0">
        {panels}
      </div>

      {/* Above the canvas, below the chat: reachable without dismissing it. */}
      {dock}
      {rail}

      {/*
        The chat floats above the canvas. The rows themselves are transparent to
        the pointer so panels behind stay clickable; only the chat content and
        the transcript opt back in.
      */}
      <div
        className="pointer-events-none absolute inset-0 grid
                   transition-[grid-template-rows] duration-500 ease-out"
        style={{ gridTemplateRows: docked ? '1fr auto 0fr' : '1fr auto 1fr' }}
      >
        <div className="min-h-0">{above}</div>
        <div className="px-6 pb-6">
          <div
            ref={chatRef}
            data-chat
            data-chat-input
            className="pointer-events-auto mx-auto w-full max-w-2xl"
          >
            {children}
          </div>
        </div>
        <div />
      </div>
    </div>
  )
}
