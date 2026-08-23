import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { GRID, type PanelPlacement } from '@shared/layout'
import type { BuildStep, PanelAction } from '@shared/panel'
import { invokePanelAction } from '@/panelBus'
import { PanelChat } from '@/components/PanelChat'
import { ProviderMark } from '@/components/ProviderMark'
import type { StoredMessage } from '@shared/conversation'
import { PROVIDER_LABELS, type ProviderName } from '@shared/provider'
import { DEFAULT_HINTS, snap } from '@/layout/engine'
import { useBuildClock } from '@/useBuildClock'

interface PanelProps {
  readonly frame: PanelPlacement
  readonly status: 'loading' | 'ready' | 'failed'
  /** Declared in the panel's manifest; rendered by the shell, not the panel. */
  readonly actions: readonly PanelAction[]
  /** Called continuously while dragging; the frame arrives already pinned. */
  readonly onFrame: (frame: PanelPlacement) => void
  readonly onClose: (id: string) => void
  /** Open this panel's build conversation, drawn over the frame. */
  readonly onTalk: (id: string) => void
  /**
   * Who would take the next instruction about this panel. On the control that
   * starts that conversation, because that is the moment it matters — the
   * builder you are about to reach is the one in force now, whoever built the
   * version on screen.
   */
  readonly provider: ProviderName
  readonly talking: boolean
  readonly thread: readonly StoredMessage[]
  readonly building: boolean
  /** What the builder is doing right now; empty when nothing has run. */
  readonly steps: readonly BuildStep[]
  readonly onRevise: (id: string, instruction: string) => void
  readonly children: ReactNode
}

type Mode = 'move' | 'resize'

/** Past this much silence a build is worth looking at rather than waiting on. */
const STALL_S = 30

export function Panel({
  frame,
  status,
  actions,
  talking,
  thread,
  building,
  steps,
  provider,
  onFrame,
  onClose,
  onTalk,
  onRevise,
  children,
}: PanelProps): React.JSX.Element {
  // Shown in the header, ticking: a build you have to open a pane to check is
  // barely better than no signal at all. A number that stops moving is the tell.
  const { total, quiet } = useBuildClock(steps, building)

  // Held in a ref so a drag reads the frame it started from, not a stale render.
  const origin = useRef<{ mode: Mode; px: number; py: number; frame: PanelPlacement } | null>(null)

  function begin(mode: Mode, event: ReactPointerEvent<HTMLElement>): void {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    origin.current = { mode, px: event.clientX, py: event.clientY, frame }
  }

  function move(event: ReactPointerEvent<HTMLElement>): void {
    const start = origin.current
    if (start === null) return

    const dx = event.clientX - start.px
    const dy = event.clientY - start.py

    if (start.mode === 'move') {
      onFrame({
        ...start.frame,
        x: snap(Math.max(0, start.frame.x + dx)),
        y: snap(Math.max(0, start.frame.y + dy)),
        // Touching a panel is what claims it (DESIGN §7).
        pinned: true,
      })
      return
    }

    const w = snap(Math.max(DEFAULT_HINTS.minW, start.frame.w + dx))
    const h = snap(Math.max(DEFAULT_HINTS.minH, start.frame.h + dy))
    // A size you chose becomes the size it wants.
    onFrame({ ...start.frame, w, h, prefW: w, prefH: h, pinned: true })
  }

  function end(event: ReactPointerEvent<HTMLElement>): void {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    origin.current = null
  }

  return (
    <section
      aria-label={frame.title}
      className={`group absolute flex flex-col overflow-hidden rounded-xl border bg-raised
                  shadow-[0_1px_2px_var(--shadow),0_16px_40px_-20px_var(--shadow)] ${
                    talking ? 'border-border-strong' : 'border-border'
                  }`}
      style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}
    >
      <header
        onPointerDown={(event) => begin('move', event)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        className="flex shrink-0 cursor-grab items-center gap-2 border-b border-border
                   px-3 py-2 select-none active:cursor-grabbing"
      >
        <span className="truncate text-xs font-medium">{frame.title}</span>
        {building ? (
          <span
            className={`shrink-0 text-[10px] tabular-nums ${
              quiet >= STALL_S ? 'text-danger' : 'text-muted'
            }`}
            title={
              quiet >= STALL_S
                ? `The builder has done nothing for ${String(quiet)}s. Open Edit to see where it stopped.`
                : 'Building — open Edit to watch'
            }
          >
            {total}s
          </span>
        ) : (
          status !== 'ready' && (
            <span className={`text-[10px] ${status === 'failed' ? 'text-danger' : 'text-muted'}`}>
              {status === 'failed' ? 'failed' : 'loading'}
            </span>
          )
        )}
        {frame.pinned && (
          <span
            className="text-[10px] text-muted"
            title="Placed by you — the engine works around it"
          >
            pinned
          </span>
        )}
        <div className="ml-auto flex items-center gap-1" onPointerDown={(e) => e.stopPropagation()}>
          {status === 'ready' &&
            actions.map((action) =>
              action.control === false ? null : action.control.as === 'button' ? (
                <button
                  key={action.name}
                  type="button"
                  onClick={() => invokePanelAction(frame.id, action.name)}
                  className="rounded border border-border px-1.5 py-0.5 text-[10px]
                             text-muted hover:text-ink"
                >
                  {action.title}
                </button>
              ) : (
                <select
                  key={action.name}
                  aria-label={action.title}
                  defaultValue=""
                  onChange={(event) => {
                    const control = action.control
                    if (control === false || control.as !== 'select') return
                    invokePanelAction(frame.id, action.name, { [control.arg]: event.target.value })
                  }}
                  className="rounded border border-border bg-raised px-1 py-0.5 text-[10px] text-muted"
                >
                  <option value="" disabled>
                    {action.title}
                  </option>
                  {action.control.options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              ),
            )}
          {/* The mark rather than the word: it is the shortest way to say both
              what the control does and who it reaches, and the header has other
              things to spend its width on. The label stays "Edit" for anyone
              reading it aloud or looking for it by name. */}
          <button
            type="button"
            title={`Talk to the builder that made this panel (${PROVIDER_LABELS[provider]})`}
            aria-label={`Edit ${frame.title}`}
            onClick={() => onTalk(frame.id)}
            className={`flex items-center rounded border px-[3px] py-[2px] ${
              talking ? 'border-border-strong bg-selection' : 'border-border hover:border-border-strong'
            }`}
          >
            <ProviderMark provider={provider} size={12} />
          </button>
        </div>
        <button
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onClose(frame.id)}
          aria-label={`Close ${frame.title}`}
          className="rounded px-1 text-muted opacity-0 transition-opacity
                     group-hover:opacity-100 hover:text-ink focus-visible:opacity-100"
        >
          ×
        </button>
      </header>

      {/* The frame stays mounted underneath: the panel keeps running, and its
          state survives, while you talk about it. */}
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0 overflow-auto">{children}</div>
        {talking && (
          <PanelChat
            title={frame.title}
            thread={thread}
            busy={building}
            steps={steps}
            provider={provider}
            onSend={(text) => onRevise(frame.id, text)}
            onClose={() => onTalk(frame.id)}
          />
        )}
      </div>

      <div
        onPointerDown={(event) => begin('resize', event)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        role="separator"
        aria-label={`Resize ${frame.title}`}
        className="absolute right-0 bottom-0 cursor-nwse-resize"
        style={{ width: GRID, height: GRID }}
      />
    </section>
  )
}
