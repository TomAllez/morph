import { useCallback, useEffect, useState, type KeyboardEvent } from 'react'
import { Composer } from '@/components/Composer'
import type { Project, Resolution, Suggestion } from '@shared/project'

const RESOLVE_DEBOUNCE_MS = 110

interface ProjectGateProps {
  readonly onOpen: (project: Project) => void
}

/** What Enter would do, phrased for a human. */
function describe(resolution: Resolution | null): { text: string; danger: boolean } | null {
  if (resolution === null) return null
  const { target } = resolution

  switch (target.action) {
    case 'open':
      return { text: `↵  open ${target.name}`, danger: false }
    case 'link': {
      const facts = [`${String(target.entries)} item${target.entries === 1 ? '' : 's'}`]
      if (target.isGitRepo) facts.push('git')
      return { text: `↵  link ${target.name} · ${facts.join(' · ')}`, danger: false }
    }
    case 'create':
      return { text: `↵  create ${target.name}`, danger: false }
    case 'error':
      return { text: target.message, danger: true }
    case 'idle':
      return null
  }
}

export function ProjectGate({ onOpen }: ProjectGateProps): React.JSX.Element {
  const [input, setInput] = useState('')
  const [resolution, setResolution] = useState<Resolution | null>(null)
  const [recents, setRecents] = useState<readonly Project[]>([])
  const [selected, setSelected] = useState(-1)
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const trimmed = input.trim()
  const isBlank = trimmed === ''

  useEffect(() => {
    void window.layers.projects.recents().then(setRecents)
  }, [])

  // Resolve what's typed, debounced so we aren't stat-ing on every keystroke.
  useEffect(() => {
    if (isBlank) {
      setResolution(null)
      setSelected(-1)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.layers.projects
        .resolve(trimmed)
        .then((next) => {
          if (!cancelled) {
            setResolution(next)
            setSelected(-1)
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) setFailure(error instanceof Error ? error.message : String(error))
        })
    }, RESOLVE_DEBOUNCE_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [trimmed, isBlank])

  // When nothing is typed, recents *are* the suggestions.
  const suggestions: readonly Suggestion[] = isBlank
    ? recents.map((project) => ({ path: project.path, label: project.displayPath }))
    : (resolution?.suggestions ?? [])

  const open = useCallback(
    async (path: string) => {
      setBusy(true)
      setFailure(null)
      try {
        onOpen(await window.layers.projects.open(path))
      } catch (error) {
        setFailure(error instanceof Error ? error.message : String(error))
      } finally {
        setBusy(false)
      }
    },
    [onOpen],
  )

  const browse = useCallback(async () => {
    const picked = await window.layers.projects.browse()
    if (picked === null) return
    // Fill the composer instead of opening: linking writes `.layers/` into the
    // folder, and that should never happen without the verb being visible first.
    setInput(picked.resolved)
    setResolution(picked)
    setSelected(-1)
  }, [])

  function commit(): void {
    if (busy) return

    if (isBlank) {
      const chosen = selected >= 0 ? suggestions[selected] : undefined
      if (chosen !== undefined) void open(chosen.path)
      return
    }

    const target = resolution?.target
    if (target === undefined || target.action === 'idle' || target.action === 'error') return
    void open(target.path)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
      event.preventDefault()
      void browse()
      return
    }

    if (event.key === 'ArrowDown' && suggestions.length > 0) {
      event.preventDefault()
      setSelected((current) => (current + 1) % suggestions.length)
      return
    }

    if (event.key === 'ArrowUp' && suggestions.length > 0) {
      event.preventDefault()
      setSelected((current) => (current <= 0 ? suggestions.length - 1 : current - 1))
      return
    }

    if (event.key === 'Tab' && suggestions.length > 0) {
      event.preventDefault()
      const pick = suggestions[selected >= 0 ? selected : 0]
      if (pick !== undefined) {
        setInput(`${pick.label}/`)
        setSelected(-1)
      }
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      setSelected(-1)
      return
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      commit()
    }
  }

  const verb = describe(resolution)
  const browseHint = window.layers.platform === 'darwin' ? '⌘O' : 'Ctrl+O'

  return (
    <Composer
      value={input}
      onChange={setInput}
      onKeyDown={handleKeyDown}
      placeholder="Open a folder to start a project…"
      ariaLabel="Project folder"
      footer={
        <div className="border-t border-border">
          {suggestions.length > 0 && (
            <ul className="max-h-56 overflow-y-auto py-1">
              {suggestions.map((suggestion, index) => (
                <li key={suggestion.path}>
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseEnter={() => setSelected(index)}
                    onClick={() => void open(suggestion.path)}
                    className={`block w-full truncate px-4 py-1.5 text-left font-mono text-xs
                                ${index === selected ? 'bg-selection text-ink' : 'text-muted'}`}
                  >
                    {suggestion.label}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <p className="px-4 py-2 text-xs text-muted">
            {failure !== null ? (
              <span className="text-danger">{failure}</span>
            ) : busy ? (
              'Opening…'
            ) : verb !== null ? (
              <span className={verb.danger ? 'text-danger' : 'text-ink'}>{verb.text}</span>
            ) : isBlank && recents.length > 0 ? (
              `Recent projects · type a path, or ${browseHint} to browse`
            ) : (
              `Type a folder path, or ${browseHint} to browse`
            )}
          </p>
        </div>
      }
    />
  )
}
