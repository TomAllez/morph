import { useEffect, useState } from 'react'
import type { Project } from '@shared/project'
import { DEFAULT_SETTINGS, type Settings as SettingsValue, type ThemePreference } from '@shared/settings'

const THEMES: readonly { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

interface SettingsProps {
  readonly project: Project | null
  readonly onClose: () => void
}

/**
 * A shell surface, deliberately not a panel. Panels are sandboxed and cannot
 * reach the host — which is right for tools you build, and wrong for the app's
 * own controls. Settings are also not work: they do not belong on the canvas,
 * in the layout, or in the project.
 */
export function Settings({ project, onClose }: SettingsProps): React.JSX.Element {
  const [settings, setSettings] = useState<SettingsValue>(DEFAULT_SETTINGS)
  const bridge = window.layers

  useEffect(() => {
    void bridge.settings.get().then(setSettings)
  }, [bridge])

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const modifier = bridge.platform === 'darwin' ? '⌘O' : 'Ctrl+O'

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      className="absolute inset-0 z-10 flex items-center justify-center bg-canvas/70 p-6"
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-border bg-raised
                   shadow-[0_1px_2px_var(--shadow),0_24px_64px_-24px_var(--shadow)]"
      >
        <header className="flex items-baseline gap-2 border-b border-border px-5 py-3">
          <h2 className="text-sm font-medium">Settings</h2>
          <span className="ml-auto text-[11px] text-muted">esc to close</span>
        </header>

        <section className="border-b border-border px-5 py-4">
          <h3 className="mb-2 text-xs text-muted">Appearance</h3>
          <div className="flex gap-1">
            {THEMES.map((theme) => {
              const active = settings.theme === theme.value
              return (
                <button
                  key={theme.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void bridge.settings.setTheme(theme.value).then(setSettings)}
                  className={`rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                    active
                      ? 'border-border-strong bg-selection text-ink'
                      : 'border-border text-muted hover:text-ink'
                  }`}
                >
                  {theme.label}
                </button>
              )
            })}
          </div>
          <p className="mt-2 text-[11px] text-muted">
            Applies to panels too — they follow the app's scheme without knowing it exists.
          </p>
        </section>

        <section className="border-b border-border px-5 py-4">
          <h3 className="mb-2 text-xs text-muted">Project</h3>
          {project === null ? (
            <p className="text-xs text-muted">No project open.</p>
          ) : (
            <>
              <p className="text-xs text-ink">{project.name}</p>
              <p className="truncate font-mono text-[11px] text-muted">{project.displayPath}</p>
            </>
          )}
          <p className="mt-2 text-[11px] text-muted">{modifier} to switch project</p>
        </section>

        <section className="px-5 py-4">
          <h3 className="mb-2 text-xs text-muted">About</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 font-mono text-[11px] text-muted">
            <dt>electron</dt>
            <dd className="text-ink">{bridge.versions.electron}</dd>
            <dt>chrome</dt>
            <dd className="text-ink">{bridge.versions.chrome}</dd>
            <dt>node</dt>
            <dd className="text-ink">{bridge.versions.node}</dd>
          </dl>
        </section>
      </div>
    </div>
  )
}
