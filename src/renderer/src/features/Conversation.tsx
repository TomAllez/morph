import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { Markdown } from '@/components/Markdown'
import { ProviderMark } from '@/components/ProviderMark'
import type { StoredMessage } from '@shared/conversation'
import { PROVIDER_LABELS, type ProviderName } from '@shared/provider'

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
    : `${shared} min-w-0 bg-raised`
}

/**
 * A reply wears the mark of whoever wrote it, in the gutter beside the bubble.
 *
 * Beside rather than inside, because it is not part of what was said, and per
 * message rather than once at the top, because the provider can change halfway
 * through a thread — after which a single heading would be quietly wrong about
 * everything above it. Nothing else marks a reply: the marks are small, they
 * repeat, and a name spelled out on every bubble would read as an argument
 * about tooling rather than a conversation.
 */
function Reply({
  by,
  children,
}: {
  readonly by: ProviderName | undefined
  readonly children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex max-w-[92%] items-start gap-2 self-start">
      {by === undefined ? (
        // A thread from before provenance was recorded. The gutter is still
        // held, so old and new replies line up rather than stepping sideways.
        <span className="w-[14px] shrink-0" aria-hidden />
      ) : (
        <span className="mt-3 shrink-0" title={PROVIDER_LABELS[by]}>
          <ProviderMark provider={by} labelled />
        </span>
      )}
      {children}
    </div>
  )
}

interface ConversationProps {
  readonly messages: readonly StoredMessage[]
  /**
   * The reply currently arriving, if any. Not yet part of the thread — and
   * carrying who is writing it, so it is marked the same way it will be once it
   * lands rather than acquiring its mark at the end.
   */
  readonly streaming: { readonly text: string; readonly by: ProviderName } | null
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
          {messages.map((message) =>
            /**
             * Not a bubble, because nobody said it: the agent wrote a line to
             * memory and this is the record of the act (DESIGN §20). Quiet, in
             * the gutter's width, and legible enough to notice — memory that
             * accrues invisibly is the thing I11 exists to prevent.
             */
            message.role === 'event' ? (
              <p
                key={message.id}
                className="flex items-center gap-2 self-stretch px-1 text-[11px] text-muted
                           before:h-px before:w-4 before:bg-border before:content-['']
                           after:h-px after:flex-1 after:bg-border after:content-['']"
              >
                {message.text}
              </p>
            ) : message.role === 'user' ? (
              <div key={message.id} className={bubble('user')}>
                {/* Left verbatim: what you typed is not a document to reformat. */}
                <p className="whitespace-pre-wrap">{message.text}</p>
              </div>
            ) : (
              <Reply key={message.id} by={message.by}>
                <div className={bubble('assistant')}>
                  <Markdown>{message.text}</Markdown>
                </div>
              </Reply>
            ),
          )}
          {streaming !== null && (
            <Reply by={streaming.by}>
              <div className={bubble('assistant')}>
                {streaming.text === '' ? (
                  <p className="text-muted">Thinking…</p>
                ) : (
                  // Partial markdown renders fine — whatever parses so far is shown.
                  <Markdown>{streaming.text}</Markdown>
                )}
              </div>
            </Reply>
          )}
        </div>
      </div>
    </div>
  )
}
