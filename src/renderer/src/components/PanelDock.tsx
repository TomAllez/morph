import { PanelIcon } from '@/components/PanelIcon'
import type { PanelCatalogEntry } from '@shared/panel'

/**
 * The dock: every panel the project has, whether or not it is on the canvas
 * (DESIGN §7).
 *
 * It exists because closing a panel used to be one-way. The directory, its
 * state and its transcript all survived a close, but nothing in the shell listed
 * them, so the panel was only recoverable by name — and `createPanel` would
 * refuse to reuse the slug anyway. The dock is the difference between the panels
 * that exist and the panels you can see.
 *
 * Crawled from disk rather than accumulated in memory: a panel the agent made,
 * or one that arrived in a `git pull`, shows up because it is *there*, not
 * because something remembered to announce it.
 *
 * On the left edge, deliberately. The composer docks along the bottom and the
 * transcript rises up the middle; the left rail is the one edge that stays clear
 * of both, so the dock never competes with the chat for the space you are
 * looking at (§7: panels never steal focus).
 */

interface PanelDockProps {
  /** Every panel on disk, sorted by id. */
  readonly panels: readonly PanelCatalogEntry[]
  /** Ids currently placed on the canvas. */
  readonly open: ReadonlySet<string>
  /** Ids whose builder is still working. */
  readonly building: ReadonlySet<string>
  readonly onOpen: (id: string) => void
  readonly onClose: (id: string) => void
}

export function PanelDock({
  panels,
  open,
  building,
  onOpen,
  onClose,
}: PanelDockProps): React.JSX.Element | null {
  // Nothing to dock: an empty rail is furniture advertising a feature you are
  // not using, and the canvas is better off without it.
  if (panels.length === 0) return null

  return (
    <nav
      aria-label="Panels"
      className="pointer-events-auto absolute top-1/2 left-3 z-10 flex -translate-y-1/2
                 flex-col gap-1 rounded-xl border border-border bg-raised/85 p-1.5
                 shadow-[0_1px_2px_var(--shadow),0_16px_40px_-24px_var(--shadow)]
                 backdrop-blur-md"
    >
      {panels.map((panel) => {
        const isOpen = open.has(panel.id)
        const isBuilding = building.has(panel.id)
        return (
          <button
            key={panel.id}
            type="button"
            // Pressed, not checked: this is a toggle whose two states are both
            // ordinary, and screen readers announce it as such.
            aria-pressed={isOpen}
            title={
              isBuilding
                ? `${panel.title} — building`
                : isOpen
                  ? `${panel.title} — click to close`
                  : `${panel.title} — click to reopen`
            }
            aria-label={`${isOpen ? 'Close' : 'Open'} ${panel.title}`}
            onClick={() => {
              if (isOpen) onClose(panel.id)
              else onOpen(panel.id)
            }}
            className={`flex size-8 items-center justify-center rounded-lg transition-colors
                        focus-visible:outline focus-visible:outline-2
                        focus-visible:outline-offset-1 focus-visible:outline-accent ${
                          isOpen
                            ? 'bg-selection text-ink'
                            : 'text-muted hover:bg-selection hover:text-ink'
                        }`}
          >
            {/*
              A build in progress pulses whether or not the panel is open, which
              is the point: close a panel mid-build and the work carries on, so
              the dock is the only place left that can tell you it is still
              running.
            */}
            <span className={isBuilding ? 'animate-pulse' : undefined}>
              <PanelIcon name={panel.icon} />
            </span>
          </button>
        )
      })}
    </nav>
  )
}
