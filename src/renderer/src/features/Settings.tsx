import { useCallback, useEffect, useState } from 'react'
import { ProviderMark } from '@/components/ProviderMark'
import type { Project } from '@shared/project'
import {
  PROVIDERS,
  PROVIDER_ENV_KEYS,
  PROVIDER_LABELS,
  PROVIDER_MODELS,
  needsKey,
  type ProviderName,
} from '@shared/provider'
import { DEFAULT_SETTINGS, type Settings as SettingsValue, type ThemePreference } from '@shared/settings'

const THEMES: readonly { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

interface SettingsProps {
  readonly project: Project | null
  /** What a reset would remove, for a confirmation that names a real amount. */
  readonly panelCount: number
  readonly messageCount: number
  readonly onDeleteData: () => Promise<void>
  /**
   * Told whenever the agent changes here, so the shell's own branding follows
   * without re-reading settings on a timer. The dialog is the only place the
   * preference can move, so one call out of it is the whole story.
   */
  readonly onAgentChange: (provider: ProviderName) => void
  readonly onClose: () => void
}

function countLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** Where the key in force came from — said plainly, because a key that is not
 * the one you just typed is the confusing case. */
function keyNote(provider: ProviderName, key: SettingsValue['agent']['key']): string {
  if (!needsKey(provider)) return 'Uses whatever your Claude Code is already signed in with.'
  const variable = PROVIDER_ENV_KEYS[provider]
  if (key === 'environment') {
    return `Using the key in ${variable}. It takes precedence over a saved one.`
  }
  if (key === 'stored') return 'A key is saved on this machine. Clear the field and save to remove it.'
  return `No key yet — turns will fail until one is set here or in ${variable}.`
}

/**
 * A shell surface, deliberately not a panel. Panels are sandboxed and cannot
 * reach the host — which is right for tools you build, and wrong for the app's
 * own controls. Settings are also not work: they do not belong on the canvas,
 * in the layout, or in the project.
 */
export function Settings({
  project,
  panelCount,
  messageCount,
  onDeleteData,
  onAgentChange,
  onClose,
}: SettingsProps): React.JSX.Element {
  const [settings, setSettings] = useState<SettingsValue>(DEFAULT_SETTINGS)
  // Two steps, and the second one says what will go. Reset by unmounting, which
  // is what closing the dialog does — so an armed confirmation never survives to
  // meet a later, absent-minded click.
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  // Held locally while it is typed, then committed — a settings write per
  // keystroke would fight the cursor and touch disk for every character.
  const [model, setModel] = useState('')
  // Never populated from settings: a key travels one way, into main (§11).
  const [apiKey, setApiKey] = useState('')
  const bridge = window.layers

  /**
   * Every settled value goes through here. The shell shows who is answering in
   * three places, and a dialog that updated only itself would leave them stating
   * yesterday's provider until something else happened to refresh them.
   */
  const apply = useCallback(
    (next: SettingsValue) => {
      setSettings(next)
      onAgentChange(next.agent.provider)
    },
    [onAgentChange],
  )

  useEffect(() => {
    void bridge.settings.get().then((value) => {
      apply(value)
      setModel(value.agent.model)
    })
  }, [apply, bridge])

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
                  onClick={() => void bridge.settings.setTheme(theme.value).then(apply)}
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
          <h3 className="mb-2 text-xs text-muted">Agent</h3>
          <div className="flex gap-1">
            {PROVIDERS.map((provider) => {
              const active = settings.agent.provider === provider
              return (
                <button
                  key={provider}
                  type="button"
                  aria-pressed={active}
                  disabled={settings.agent.overridden}
                  onClick={() => {
                    // The model is cleared with the provider: a name that meant
                    // something to one backend is a 404 on the other.
                    void bridge.settings
                      .setProvider({ provider, model: '' })
                      .then((next) => {
                        apply(next)
                        setModel(next.agent.model)
                      })
                  }}
                  className={`rounded-lg border px-3 py-1.5 text-xs transition-colors disabled:opacity-50 ${
                    active
                      ? 'border-border-strong bg-selection text-ink'
                      : 'border-border text-muted hover:text-ink'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <ProviderMark provider={provider} size={13} />
                    {PROVIDER_LABELS[provider]}
                  </span>
                </button>
              )
            })}
          </div>

          <label className="mt-3 block text-[11px] text-muted" htmlFor="agent-model">
            Model
          </label>
          <input
            id="agent-model"
            value={model}
            spellCheck={false}
            disabled={settings.agent.overridden}
            placeholder={
              PROVIDER_MODELS[settings.agent.provider] === ''
                ? 'whatever Claude Code is configured with'
                : PROVIDER_MODELS[settings.agent.provider]
            }
            onChange={(event) => setModel(event.target.value)}
            onBlur={() => {
              void bridge.settings
                .setProvider({ provider: settings.agent.provider, model })
                .then(apply)
            }}
            className="mt-1 w-full rounded-lg border border-border bg-canvas px-2 py-1.5
                       font-mono text-[11px] text-ink outline-none focus:border-border-strong
                       disabled:opacity-50"
          />

          {needsKey(settings.agent.provider) && (
            <>
              <label className="mt-3 block text-[11px] text-muted" htmlFor="agent-key">
                API key
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  id="agent-key"
                  type="password"
                  value={apiKey}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={settings.agent.key === 'none' ? 'paste a key' : '••••••••'}
                  onChange={(event) => setApiKey(event.target.value)}
                  className="min-w-0 flex-1 rounded-lg border border-border bg-canvas px-2 py-1.5
                             font-mono text-[11px] text-ink outline-none focus:border-border-strong"
                />
                <button
                  type="button"
                  onClick={() => {
                    // Cleared from the field on save: the key is not readable
                    // back out of the app, and a box that keeps showing it
                    // would imply otherwise.
                    void bridge.settings
                      .setApiKey(settings.agent.provider, apiKey)
                      .then((next) => {
                        apply(next)
                        setApiKey('')
                      })
                  }}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted
                             hover:border-border-strong hover:text-ink"
                >
                  Save
                </button>
              </div>
            </>
          )}

          <p className="mt-2 text-[11px] leading-5 text-muted">
            {settings.agent.overridden
              ? 'LAYERS_PROVIDER is set, so the environment is choosing. Unset it to change this here.'
              : keyNote(settings.agent.provider, settings.agent.key)}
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

        <section className="border-b border-border px-5 py-4">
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

        {/* Last, and the only irreversible control in the app. */}
        {project !== null && (
          <section className="px-5 py-4">
            <h3 className="mb-2 text-xs text-muted">Delete project data</h3>
            <p className="text-[11px] leading-5 text-muted">
              Removes every panel and its history, the conversation and its archives, the
              layout, and the project digest.{' '}
              <span className="text-ink">
                Your own files stay where they are — they live beside {' '}
                <code className="font-mono">.layers/</code>, not inside it.
              </span>{' '}
              The project stays open and usable, just empty.
            </p>

            {failure !== null && <p className="mt-2 text-[11px] text-ink">{failure}</p>}

            {confirming ? (
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => {
                    setDeleting(true)
                    setFailure(null)
                    // Closing on success is the caller's: the workspace it
                    // clears is also what dismisses this dialog.
                    onDeleteData()
                      .catch((error: unknown) => {
                        setFailure(error instanceof Error ? error.message : String(error))
                        setConfirming(false)
                      })
                      .finally(() => setDeleting(false))
                  }}
                  className="rounded-lg border border-border-strong bg-selection px-3 py-1.5
                             text-xs text-ink disabled:opacity-50"
                >
                  {deleting
                    ? 'Deleting…'
                    : `Delete ${countLabel(panelCount, 'panel')} and ${countLabel(messageCount, 'message')}`}
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirming(false)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted
                             hover:text-ink disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                className="mt-3 rounded-lg border border-border px-3 py-1.5 text-xs text-muted
                           hover:border-border-strong hover:text-ink"
              >
                Delete project data…
              </button>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
