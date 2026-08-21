import { useState, type KeyboardEvent } from 'react'
import { Composer } from '@/components/Composer'
import type { Project } from '@shared/project'

interface ChatProps {
  readonly project: Project
  readonly busy: boolean
  readonly onCancel: () => void
  readonly onSend: (text: string) => void
}

export function Chat({ project, busy, onCancel, onSend }: ChatProps): React.JSX.Element {
  const [draft, setDraft] = useState('')

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // Escape stops a reply in flight; the partial text is kept.
    if (event.key === 'Escape' && busy) {
      event.preventDefault()
      onCancel()
      return
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    const text = draft.trim()
    if (text === '') return
    onSend(text)
    setDraft('')
  }

  return (
    <Composer
      value={draft}
      onChange={setDraft}
      onKeyDown={handleKeyDown}
      placeholder="What are you working on?"
      ariaLabel="Message"
      footer={
        // The only persistent indicator in the app: which project you are in.
        <div className="flex items-baseline gap-2 border-t border-border px-4 py-2">
          <span className="text-xs text-ink">{project.name}</span>
          <span className="truncate font-mono text-xs text-muted">{project.displayPath}</span>
          {busy && <span className="ml-auto shrink-0 text-xs text-muted">esc to stop</span>}
        </div>
      }
    />
  )
}
