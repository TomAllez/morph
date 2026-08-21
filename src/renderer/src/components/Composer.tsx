import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'

const MAX_HEIGHT_PX = 200

interface ComposerProps {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  readonly placeholder: string
  readonly ariaLabel: string
  /**
   * Rendered inside the composer surface, above the input — for what the message
   * carries but is not typed, like staged attachments. Inside rather than above
   * so it reads as part of the draft, and leaves with it when the draft is sent.
   */
  readonly header?: ReactNode
  /** Rendered inside the composer surface, under a hairline. */
  readonly footer: ReactNode
  /**
   * Exposes the input so a caller can take focus — dropping a file needs to land
   * the cursor here, and `autoFocus` only fires on mount.
   */
  readonly inputRef?: RefObject<HTMLTextAreaElement | null>
}

/**
 * Presentational only. The project gate and the chat both drive this — same
 * surface, same affordances, different meaning for what you type.
 */
export function Composer({
  value,
  onChange,
  onKeyDown,
  placeholder,
  ariaLabel,
  header,
  footer,
  inputRef,
}: ComposerProps): React.JSX.Element {
  const own = useRef<HTMLTextAreaElement>(null)
  const textarea = inputRef ?? own

  // Grow with the content up to a ceiling, then scroll internally.
  useLayoutEffect(() => {
    const el = textarea.current
    if (el === null) return
    el.style.height = 'auto'
    el.style.height = `${String(Math.min(el.scrollHeight, MAX_HEIGHT_PX))}px`
  }, [value])

  return (
    <div className="mx-auto w-full max-w-2xl">
      <div
        className="overflow-hidden rounded-2xl border border-border bg-raised transition-colors
                   shadow-[0_1px_2px_var(--shadow),0_12px_32px_-16px_var(--shadow)]
                   focus-within:border-border-strong"
      >
        {header}
        <textarea
          ref={textarea}
          rows={1}
          value={value}
          autoFocus
          spellCheck={false}
          placeholder={placeholder}
          aria-label={ariaLabel}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          className="block w-full resize-none bg-transparent px-4 py-3.5 text-sm
                     leading-6 text-ink placeholder:text-muted focus:outline-none"
        />
        {footer}
      </div>
    </div>
  )
}
