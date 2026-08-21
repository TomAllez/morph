import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { Markdown } from '@/components/Markdown'
import type { StoredMessage } from '@shared/conversation'

/** How close to the bottom still counts as "following along". */
const STICK_THRESHOLD_PX = 48

/**
 * Both sides get a bubble; side and fill carry the difference. Over a canvas of
 * panels a bubble also reads better than loose text — it has an edge, so it
 * stays legible against whatever is behind it.
 */
function bubble(role: StoredMessage['role']): string {
  const shared = 'rounded-2xl border border-border px-4 py-2 text-sm leading-6'
  return role === 'user'
    ? `${shared} max-w-[85%] self-end bg-selection`
    : `${shared} max-w-[92%] self-start bg-raised`
}

interface ConversationProps {
  readonly messages: readonly StoredMessage[]
  /** The reply currently arriving, if any. Not yet part of the thread. */
  readonly streaming: string | null
  /** Recede: veil upward from the composer, and stop taking the pointer. */
  readonly dimmed: boolean
  /** Wraps only the messages, so the layout engine can reserve exactly that. */
  readonly contentRef: RefObject<HTMLDivElement | null>
}

/**
 * The conversation, including its own scrolling.
 *
 * The viewport lives here rather than in the workspace: scrolling is a property
 * of a conversation, not of the screen it happens to sit on. Owning it also
 * means this component can address its own scroller directly instead of
 * reaching outward through `scrollIntoView` and hoping the right ancestor
 * catches it.
 *
 * The viewport itself stays transparent to the pointer — it spans the full
 * width, and the canvas underneath must remain reachable. Only the messages
 * take events, which is also what makes the wheel scroll here rather than
 * anywhere else.
 */
export function Conversation({
  messages,
  streaming,
  dimmed,
  contentRef,
}: ConversationProps): React.JSX.Element {
  const viewport = useRef<HTMLDivElement>(null)
  const following = useRef(true)

  const onScroll = useCallback(() => {
    const element = viewport.current
    if (element === null) return
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    following.current = distance <= STICK_THRESHOLD_PX
  }, [])

  useEffect(() => {
    // Only chase the bottom if you were already there. Scrolling up to re-read
    // something while a reply streams in must not yank you back down.
    if (!following.current) return
    const element = viewport.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [messages, streaming])

  return (
    <div
      ref={viewport}
      onScroll={onScroll}
      data-dimmed={dimmed}
      className="conversation pointer-events-none h-full overflow-y-auto"
    >
      {/* Messages hug the composer and grow upward, as a conversation should. */}
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-end px-6 pt-12 pb-4">
        {/* The veil and the scrollbar are handled by `.conversation` above; all
            this level decides is whether the messages still take the pointer. */}
        <div
          ref={contentRef}
          data-chat
          className={`flex flex-col gap-3 ${dimmed ? 'pointer-events-none' : 'pointer-events-auto'}`}
        >
          {messages.map((message) => (
            <div key={message.id} className={bubble(message.role)}>
              {message.role === 'user' ? (
                // Left verbatim: what you typed is not a document to reformat.
                <p className="whitespace-pre-wrap">{message.text}</p>
              ) : (
                <Markdown>{message.text}</Markdown>
              )}
            </div>
          ))}
          {streaming !== null && (
            <div className={bubble('assistant')}>
              {streaming === '' ? (
                <p className="text-muted">Thinking…</p>
              ) : (
                // Partial markdown renders fine — whatever parses so far is shown.
                <Markdown>{streaming}</Markdown>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
