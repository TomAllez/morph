import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ProviderMark } from '@/components/ProviderMark'
import type { StoredMessage } from '@shared/conversation'
import type { BuildStep } from '@shared/panel'
import { PROVIDER_LABELS, type ProviderName } from '@shared/provider'
import { useBuildClock } from '@/useBuildClock'

interface PanelChatProps {
  readonly title: string
  readonly thread: readonly StoredMessage[]
  readonly busy: boolean
  /** The current build, step by step. Replaced by the next one. */
  readonly steps: readonly BuildStep[]
  /** Who takes the next instruction. Past ones say for themselves who took them. */
  readonly provider: ProviderName
  readonly onSend: (text: string) => void
  readonly onClose: () => void
}

/** Matches BUILD_TIMEOUT_MS in panelBuilder — worth stating rather than implying. */
const BUILD_TIMEOUT_S = 480

/** Long enough that a real generation step has finished; short enough to warn. */
const QUIET_S = 30

function label(kind: BuildStep['kind']): string {
  return kind === 'tool' ? 'text-muted font-mono' : kind === 'error' ? 'text-danger' : 'text-ink/70'
}

/**
 * A panel's build conversation, inside the panel.
 *
 * Living here rather than in the main composer removes the routing question
 * entirely: there is no inferring or focus-tracking to get wrong, because the
 * input you type into *is* the address. It also keeps the panel self-contained —
 * the thing and the discussion about the thing in one place.
 *
 * Drawn over the frame rather than replacing it, so the panel underneath keeps
 * running and holds its state while you talk about it.
 */
export function PanelChat({
  title,
  thread,
  busy,
  steps,
  provider,
  onSend,
  onClose,
}: PanelChatProps): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const tail = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  const { total, quiet } = useBuildClock(steps, busy)

  useEffect(() => {
    tail.current?.scrollIntoView({ block: 'end' })
  }, [thread, steps, busy])

  useLayoutEffect(() => {
    input.current?.focus()
  }, [])

  function submit(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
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
    <div className="absolute inset-0 flex flex-col bg-raised/95 backdrop-blur-sm">
      <div className="flex shrink-0 items-baseline gap-2 border-b border-border px-3 py-1.5">
        <span className="self-center" title={PROVIDER_LABELS[provider]}>
          <ProviderMark provider={provider} size={12} labelled />
        </span>
        <span className="text-[11px] text-ink">builder</span>
        <span className="truncate text-[11px] text-muted">{title}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Back to the panel"
          className="ml-auto rounded px-1 text-muted hover:text-ink"
        >
          ×
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        <div className="flex flex-col gap-2">
          {thread.length === 0 && (
            <p className="text-[11px] text-muted">
              Ask for a change and the builder that made this panel will apply it.
            </p>
          )}
          {thread.map((message) =>
            /**
             * Neither party speaking: something that was done to the panel
             * (DESIGN §21). Drawn as a rule with the line on it rather than as
             * a bubble, because a bubble is a thing someone said, and reading
             * "panel.jsx changed outside the builder" as the builder's own
             * remark is worse than not showing it.
             */
            message.role === 'event' ? (
              <p
                key={message.id}
                className="my-0.5 flex items-center gap-2 self-stretch text-[10px] text-muted
                           before:h-px before:flex-1 before:bg-border before:content-['']
                           after:h-px after:flex-1 after:bg-border after:content-['']"
              >
                {message.text}
              </p>
            ) : message.role === 'user' ? (
              <p
                key={message.id}
                className="max-w-[90%] self-end rounded-lg bg-selection px-2 py-1 text-[11px]
                           leading-5 whitespace-pre-wrap"
              >
                {message.text}
              </p>
            ) : (
              // Marked with whoever built that revision, which is not always
              // whoever would build the next one: a panel outlives a preference.
              <div key={message.id} className="flex max-w-full items-start gap-1.5 self-start">
                {message.by === undefined ? (
                  <span className="w-3 shrink-0" aria-hidden />
                ) : (
                  <span className="mt-2 shrink-0" title={PROVIDER_LABELS[message.by]}>
                    <ProviderMark provider={message.by} size={12} labelled />
                  </span>
                )}
                <p className="min-w-0 rounded-lg px-1 py-1 text-[11px] leading-5 whitespace-pre-wrap text-muted">
                  {message.text}
                </p>
              </div>
            ),
          )}
          {/* What the builder is actually doing. The elapsed column is the point:
              a stalled build shows as a gap, not as an absence. */}
          {steps.length > 0 && (
            <div className="flex flex-col gap-0.5 border-t border-border pt-2">
              {steps.map((step, index) =>
                // The instruction is already above as a bubble whenever there is
                // a thread; showing it twice just pushes the work off screen.
                step.kind === 'start' && thread.length > 0 ? null : (
                  <div key={index} className="flex gap-2 text-[10px] leading-4">
                    <span className="w-9 shrink-0 text-right tabular-nums text-muted/70">
                      {step.at.toFixed(1)}s
                    </span>
                    <span className={`min-w-0 break-words ${label(step.kind)}`}>{step.text}</span>
                  </div>
                ),
              )}
            </div>
          )}

          {busy && (
            <p className="text-[10px] text-muted">
              <span className="tabular-nums">{total}s</span>
              {quiet >= QUIET_S ? (
                // Naming the timeout turns "is this dead?" into a question with
                // an answer and a deadline.
                <span className="text-danger">
                  {' '}
                  — nothing for {quiet}s. Gives up at {BUILD_TIMEOUT_S}s.
                </span>
              ) : (
                <span> — working…</span>
              )}
            </p>
          )}
          <div ref={tail} />
        </div>
      </div>

      <div className="shrink-0 border-t border-border p-2">
        <textarea
          ref={input}
          rows={2}
          value={draft}
          spellCheck={false}
          placeholder="Change this panel…"
          aria-label={`Change ${title}`}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={submit}
          className="block w-full resize-none rounded-lg border border-border bg-canvas px-2 py-1.5
                     text-[11px] leading-5 text-ink placeholder:text-muted focus:outline-none
                     focus:border-border-strong"
        />
      </div>
    </div>
  )
}
