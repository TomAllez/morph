import { useEffect, useRef, useState } from 'react'
import {
  File,
  FileJson,
  FileSpreadsheet,
  FileText,
  FolderClosed,
  FolderOpen,
  FolderTree,
  Image,
  X,
} from 'lucide-react'
import type { DocumentNode, DocumentTree } from '@shared/documents'
import { extensionOf } from '@shared/wiring'
import { formatBytes } from '@shared/files'
import type { PanelCatalogEntry } from '@shared/panel'

/**
 * The document rail: what the work is about (DESIGN §14).
 *
 * The counterpart to the dock. `.layers/` holds what Layers made and the root
 * holds what the work is about (§9), and for a long time the shell listed only
 * the first half — a file you dropped existed afterwards only in the sentence you
 * typed about it.
 *
 * **On the right edge, and the reason is a process of elimination.** The composer
 * owns the bottom, the transcript rises up the middle, and the left rail is the
 * dock's by the argument in `PanelDock.tsx`. The right edge is the only one clear
 * of all three, which also gives §9's two halves one edge each.
 *
 * **It floats; it does not occupy layout.** `App`'s `measure()` reserves space for
 * the chat and the transcript and feeds that to `reflow`, so a rail inside the
 * canvas would rearrange panels you had placed — and §8 is explicit that your
 * arrangement is not the engine's to rearrange. So the rail overlays, exactly as
 * the dock does, and opening it never moves anything.
 */

interface DocumentRailProps {
  readonly tree: DocumentTree
  readonly open: boolean
  readonly onToggle: () => void
  /**
   * Panels that declare they can open this document, best first. Computed by
   * `App` from the manifests rather than here: which panel handles what is a
   * routing question, and the rail's job is to draw and to ask.
   */
  readonly handlersFor: (relativePath: string) => readonly PanelCatalogEntry[]
  /** Double-click: route it. `App` decides where, including "nowhere yet". */
  readonly onOpen: (relativePath: string) => void
  /** "Open with…": the gesture that writes a persisted override (§14). */
  readonly onOpenWith: (relativePath: string, panelId: string) => void
}

/**
 * A glyph per family, not per extension.
 *
 * Only broad enough to make a listing scannable — the alternative is a table
 * mapping a hundred extensions to icons, which is a lot of code to say "this row
 * is a file".
 */
function DocumentIcon({ name }: { readonly name: string }): React.JSX.Element {
  const extension = extensionOf(name)
  if (extension === '.csv' || extension === '.tsv' || extension === '.xlsx') {
    return <FileSpreadsheet size={14} />
  }
  if (extension === '.json' || extension === '.jsonl' || extension === '.yaml') {
    return <FileJson size={14} />
  }
  if (extension === '.md' || extension === '.txt') return <FileText size={14} />
  if (['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp'].includes(extension)) {
    return <Image size={14} />
  }
  return <File size={14} />
}

/** Where a context menu was opened, and on what. */
interface MenuAt {
  readonly relativePath: string
  readonly x: number
  readonly y: number
}

interface RowsProps {
  readonly nodes: readonly DocumentNode[]
  readonly truncated: boolean
  readonly depth: number
  readonly expanded: ReadonlySet<string>
  readonly onExpand: (relativePath: string) => void
  readonly onOpen: (relativePath: string) => void
  readonly onMenu: (at: MenuAt) => void
}

function Rows({
  nodes,
  truncated,
  depth,
  expanded,
  onExpand,
  onOpen,
  onMenu,
}: RowsProps): React.JSX.Element {
  return (
    <ul className="min-w-0">
      {nodes.map((node) => {
        const isOpen = expanded.has(node.relativePath)
        return (
          <li key={node.relativePath} className="min-w-0">
            <button
              type="button"
              // A directory toggles on a single click, because that is the only
              // thing a directory does. A document needs two, because one click
              // is how you select a row and opening it may start a build.
              onClick={() => {
                if (node.directory) onExpand(node.relativePath)
              }}
              onDoubleClick={() => {
                if (!node.directory) onOpen(node.relativePath)
              }}
              onContextMenu={(event) => {
                if (node.directory) return
                event.preventDefault()
                onMenu({ relativePath: node.relativePath, x: event.clientX, y: event.clientY })
              }}
              title={node.relativePath}
              className="flex w-full min-w-0 items-center gap-1.5 rounded-md py-1 pr-1.5
                         text-left text-xs text-muted transition-colors
                         hover:bg-selection hover:text-ink
                         focus-visible:outline focus-visible:outline-2
                         focus-visible:outline-offset-1 focus-visible:outline-accent"
              style={{ paddingLeft: `${String(depth * 12 + 6)}px` }}
            >
              <span className="shrink-0">
                {node.directory ? (
                  isOpen ? (
                    <FolderOpen size={14} />
                  ) : (
                    <FolderClosed size={14} />
                  )
                ) : (
                  <DocumentIcon name={node.name} />
                )}
              </span>
              <span className="truncate">{node.name}</span>
              {!node.directory && (
                <span className="ml-auto shrink-0 text-[10px] tabular-nums opacity-50">
                  {formatBytes(node.bytes)}
                </span>
              )}
            </button>
            {node.directory && isOpen && (
              <Rows
                nodes={node.children}
                truncated={node.truncated}
                depth={depth + 1}
                expanded={expanded}
                onExpand={onExpand}
                onOpen={onOpen}
                onMenu={onMenu}
              />
            )}
          </li>
        )
      })}
      {/*
        The cap admitting what it dropped. A listing that stops silently is read
        as a complete one, and then the project appears not to contain a file it
        does — the same defect as a truncated build listing (DESIGN §14).
      */}
      {truncated && (
        <li
          className="py-1 pr-1.5 text-[10px] text-muted italic opacity-70"
          style={{ paddingLeft: `${String(depth * 12 + 24)}px` }}
        >
          more here than is shown
        </li>
      )}
    </ul>
  )
}

export function DocumentRail({
  tree,
  open,
  onToggle,
  handlersFor,
  onOpen,
  onOpenWith,
}: DocumentRailProps): React.JSX.Element | null {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // Any click elsewhere, or Escape, dismisses it — a context menu that outlives
  // the gesture that opened it is furniture.
  useEffect(() => {
    if (menu === null) return
    function onDown(event: MouseEvent): void {
      if (menuRef.current?.contains(event.target as Node) !== true) setMenu(null)
    }
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') setMenu(null)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  // Nothing to browse: an empty rail is furniture advertising a feature you are
  // not using, which is the rule the dock already follows.
  if (tree.documents.length === 0) return null

  const handlers = menu === null ? [] : handlersFor(menu.relativePath)

  return (
    <>
      <div
        className="pointer-events-auto absolute top-1/2 right-3 z-10 flex max-h-[70vh]
                   -translate-y-1/2 flex-col rounded-xl border border-border bg-raised/85
                   shadow-[0_1px_2px_var(--shadow),0_16px_40px_-24px_var(--shadow)]
                   backdrop-blur-md"
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? 'Hide documents' : 'Show documents'}
          title={open ? 'Hide documents' : 'Show documents'}
          onClick={onToggle}
          className={`flex items-center gap-2 rounded-xl p-1.5 transition-colors
                      focus-visible:outline focus-visible:outline-2
                      focus-visible:outline-offset-1 focus-visible:outline-accent ${
                        open
                          ? 'text-ink'
                          : 'text-muted hover:bg-selection hover:text-ink'
                      }`}
        >
          <span className="flex size-8 shrink-0 items-center justify-center">
            {open ? <X size={16} /> : <FolderTree size={16} />}
          </span>
          {open && <span className="pr-2 text-xs">Documents</span>}
        </button>

        {open && (
          <div className="w-60 overflow-y-auto border-t border-border px-1 pt-1 pb-1.5">
            <Rows
              nodes={tree.documents}
              truncated={tree.truncated}
              depth={0}
              expanded={expanded}
              onExpand={(path) => {
                setExpanded((current) => {
                  const next = new Set(current)
                  if (!next.delete(path)) next.add(path)
                  return next
                })
              }}
              onOpen={onOpen}
              onMenu={setMenu}
            />
          </div>
        )}
      </div>

      {/*
        "Open with…" — the one gesture that persists a routing decision (§14). A
        plain double-click deliberately does not: a builder's `*.csv` is a claim
        about what its panel can do, not a person's decision about where their
        documents go.
      */}
      {menu !== null && (
        <div
          ref={menuRef}
          role="menu"
          className="pointer-events-auto absolute z-30 min-w-44 rounded-lg border border-border
                     bg-raised p-1 text-xs shadow-[0_8px_24px_-8px_var(--shadow)]"
          style={{ left: menu.x, top: menu.y, transform: 'translateX(-100%)' }}
        >
          <div className="truncate px-2 py-1 text-[10px] text-muted">
            Open {menu.relativePath} with
          </div>
          {handlers.length === 0 ? (
            <div className="px-2 py-1 text-muted italic">no panel yet — double-click to ask</div>
          ) : (
            handlers.map((panel) => (
              <button
                key={panel.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  onOpenWith(menu.relativePath, panel.id)
                  setMenu(null)
                }}
                className="block w-full truncate rounded px-2 py-1 text-left text-ink
                           hover:bg-selection"
              >
                {panel.title}
              </button>
            ))
          )}
        </div>
      )}
    </>
  )
}
