import { useEffect, type ReactNode, type RefObject } from 'react'
import { GRID } from '@shared/layout'

interface WorkspaceProps {
  /** Composer sits centred when false, settles to the bottom when true. */
  readonly docked: boolean
  /** Fills the region above the composer. Scrolling, if any, is its own. */
  readonly above: ReactNode
  /** Conversation receded: the canvas comes back into focus behind it. */
  readonly dimmed: boolean
  /** Absolutely positioned panels, drawn on the canvas beneath the chat. */
  readonly panels: ReactNode
  /**
   * The panel dock, pinned to the left edge. Outside the canvas div so it is not
   * measured as space panels may be placed into, and outside the scrim so it
   * stays legible while the conversation holds attention — it is how you get
   * back to a panel, which must not require dismissing the chat first.
   */
  readonly dock?: ReactNode
  readonly canvasRef: RefObject<HTMLDivElement | null>
  readonly chatRef: RefObject<HTMLDivElement | null>
  readonly children: ReactNode
}

export function Workspace({
  docked,
  above,
  dimmed,
  panels,
  dock,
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

      {/*
        Puts the canvas out of focus while the conversation holds attention.

        Its own layer, and deliberately between the canvas and the chat: a
        backdrop filter samples only what has already painted, so this sits
        after the panels and before the messages, which is precisely the set it
        should soften. It spans the window rather than the conversation's row,
        because a blur bounded by that row would end in a hard line across the
        middle of the canvas. `.conversation-scrim` thins it upward instead.
      */}
      <div
        aria-hidden
        data-dimmed={dimmed}
        className="conversation-scrim pointer-events-none absolute inset-0"
      />

      {/* After the scrim so the dock does not blur with the canvas behind it. */}
      {dock}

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
