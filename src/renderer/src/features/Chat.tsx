import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Composer } from '@/components/Composer'
import { formatBytes, type AttachedFile } from '@shared/files'
import type { Project } from '@shared/project'

interface ChatProps {
  readonly project: Project
  readonly busy: boolean
  /**
   * Files dropped but not yet sent. They are already in the project — dropping
   * copies — so this is about what the *message* carries, not what exists.
   */
  readonly attachments: readonly AttachedFile[]
  readonly onUnstage: (relativePath: string) => void
  /** Opens the native picker, for a file you have to go and find. */
  readonly onPick: () => void
  readonly onCancel: () => void
  readonly onSend: (text: string) => void
  /** False when the thread is already empty — nothing to end. */
  readonly canStartNew: boolean
  readonly onStartNew: () => void
}

export function Chat({
  project,
  busy,
  attachments,
  onUnstage,
  onPick,
  onCancel,
  onSend,
  canStartNew,
  onStartNew,
}: ChatProps): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)

  // A file arrives with something to say about it. Dropping one puts the cursor
  // where you would say it, so the drag ends ready to type rather than needing a
  // click first.
  const count = attachments.length
  const previousCount = useRef(count)
  useEffect(() => {
    if (count > previousCount.current) input.current?.focus()
    previousCount.current = count
  }, [count])

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // The same chord the project gate uses to browse for a folder — one verb,
    // one key, and which one you get follows from where you are.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
      event.preventDefault()
      onPick()
      return
    }

    // Escape stops a reply in flight; the partial text is kept.
    if (event.key === 'Escape' && busy) {
      event.preventDefault()
      onCancel()
      return
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    const text = draft.trim()
    // An attachment is a complete thought on its own: dropping a file and
    // pressing Enter still sends, it just sends without a covering note.
    if (text === '' && count === 0) return
    onSend(text)
    setDraft('')
  }

  const pickHint = window.layers.platform === 'darwin' ? '⌘O' : 'Ctrl+O'

  return (
    <Composer
      value={draft}
      onChange={setDraft}
      onKeyDown={handleKeyDown}
      inputRef={input}
      placeholder={count === 0 ? 'What are you working on?' : 'What should I do with it?'}
      ariaLabel="Message"
      header={
        count === 0 ? null : (
          <ul className="flex flex-wrap gap-1.5 px-3 pt-3">
            {attachments.map((file) => (
              <li
                key={file.relativePath}
                className="flex items-baseline gap-2 rounded-lg border border-border
                           bg-canvas py-1 pl-2.5 pr-1"
              >
                <span className="font-mono text-xs text-ink">{file.relativePath}</span>
                <span className="text-xs text-muted">{formatBytes(file.bytes)}</span>
                <button
                  type="button"
                  onClick={() => onUnstage(file.relativePath)}
                  // "Leave out", not "delete": the copy into the project already
                  // happened and is not undone here. Removing it from a message
                  // you have not sent should not reach into your folder.
                  title="Leave out of this message"
                  aria-label={`Leave ${file.relativePath} out of this message`}
                  className="rounded px-1 text-xs text-muted hover:text-ink"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )
      }
      footer={
        // Which project you are in — the only persistent indicator in the app —
        // and the one control that belongs beside it, since adding a file is the
        // one thing you do *to* a project rather than to a panel.
        <div className="flex items-baseline gap-2 border-t border-border px-4 py-2">
          <span className="text-xs text-ink">{project.name}</span>
          <span className="truncate font-mono text-xs text-muted">{project.displayPath}</span>
          <div className="ml-auto flex shrink-0 items-baseline gap-2">
            {busy && <span className="text-xs text-muted">esc to stop</span>}
            {/* Only once there is a conversation to end. Sits beside the project
                because that is what it is scoped to: the thread goes, the panels
                you built stay. */}
            {canStartNew && (
              <button
                type="button"
                onClick={onStartNew}
                title="Archive this conversation and start a new one. Panels are kept."
                aria-label="New conversation"
                className="rounded border border-border px-1.5 py-0.5 text-[10px]
                           text-muted hover:text-ink"
              >
                New conversation
              </button>
            )}
            {/* Not disabled while a reply streams: staging a file mid-turn is
                fine, it simply travels with whatever you send next. */}
            <button
              type="button"
              onClick={onPick}
              title={`Browse for files to add to ${project.name} (${pickHint})`}
              aria-label="Add files"
              className="rounded border border-border px-1.5 py-0.5 text-[10px]
                         text-muted hover:text-ink"
            >
              Add files
            </button>
          </div>
        </div>
      }
    />
  )
}
