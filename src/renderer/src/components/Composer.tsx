import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'

const MAX_HEIGHT_PX = 200

interface ComposerProps {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  readonly placeholder: string
  readonly ariaLabel: string
  /** Rendered inside the composer surface, under a hairline. */
  readonly footer: ReactNode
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
  footer,
}: ComposerProps): React.JSX.Element {
  const textarea = useRef<HTMLTextAreaElement>(null)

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
