import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

/**
 * Assistant replies, rendered.
 *
 * `react-markdown` builds a React tree rather than an HTML string, and raw HTML
 * in the source is inert unless `rehype-raw` is added — which it deliberately is
 * not. So model output cannot inject markup, and there is no sanitiser to keep
 * correctly configured.
 *
 * Every element is mapped to the app's tokens: markdown should look like it
 * belongs to this app, not like a document pasted into it.
 */
const COMPONENTS: Components = {
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,

  h1: ({ children }) => (
    <h3 className="mt-3 mb-1.5 text-sm font-semibold first:mt-0">{children}</h3>
  ),
  h2: ({ children }) => (
    <h3 className="mt-3 mb-1.5 text-sm font-semibold first:mt-0">{children}</h3>
  ),
  h3: ({ children }) => <h4 className="mt-3 mb-1.5 text-sm font-medium first:mt-0">{children}</h4>,
  h4: ({ children }) => <h4 className="mt-3 mb-1.5 text-sm font-medium first:mt-0">{children}</h4>,

  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-0.5 pl-5 first:mt-0 last:mb-0">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 list-decimal space-y-0.5 pl-5 first:mt-0 last:mb-0">{children}</ol>
  ),
  li: ({ children }) => <li className="marker:text-muted">{children}</li>,

  strong: ({ children }) => <strong className="font-semibold text-ink">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="text-muted line-through">{children}</del>,

  a: ({ href, children }) => (
    // Opened by the main process in the OS browser: the shell refuses to
    // navigate away from itself (see setWindowOpenHandler in main).
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-accent underline underline-offset-2"
    >
      {children}
    </a>
  ),

  code: ({ className, children }) => {
    // No language class means an inline span; fenced blocks carry `language-*`.
    const fenced = typeof className === 'string' && className.startsWith('language-')
    if (!fenced) {
      return (
        <code className="rounded border border-border bg-canvas px-1 py-0.5 font-mono text-[0.85em]">
          {children}
        </code>
      )
    }
    return <code className="font-mono text-[12px] leading-relaxed">{children}</code>
  },
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-lg border border-border bg-canvas p-3 first:mt-0 last:mb-0">
      {children}
    </pre>
  ),

  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-border pl-3 text-muted">{children}</blockquote>
  ),
  hr: () => <hr className="my-3 border-border" />,

  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-border px-2 py-1 text-left font-medium">{children}</th>
  ),
  td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
}

export function Markdown({ children }: { children: string }): React.JSX.Element {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
      {children}
    </ReactMarkdown>
  )
}
