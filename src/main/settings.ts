import { app, ipcMain, nativeTheme } from 'electron'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DEFAULT_AGENT_SETTINGS,
  PROVIDER_ENV_KEYS,
  PROVIDER_MODELS,
  isProviderName,
  needsKey,
  type AgentSettings,
  type KeySource,
  type ProviderName,
} from '../shared/provider'
import {
  DEFAULT_SETTINGS,
  SETTINGS_CHANNELS,
  isProviderChoice,
  isThemePreference,
  type ProviderChoice,
  type Settings,
  type ThemePreference,
} from '../shared/settings'

/**
 * App-level settings, kept beside the app rather than in a project: they follow
 * the user, not the work.
 *
 * Theme is applied through `nativeTheme.themeSource`, which overrides
 * `prefers-color-scheme` for every web contents in the app. That matters more
 * than it looks: panel frames are separate documents on their own scheme, and
 * this reaches them too — so a panel follows the theme without the host having
 * to tell it anything, and without a panel knowing themes exist.
 *
 * The agent provider lives here for the same reason (DESIGN §11): which model
 * answers you is a preference about the tool, not a fact about the project.
 */

/** What is on disk. The public `Settings` is a projection of it. */
interface StoredSettings {
  theme: ThemePreference
  provider: ProviderName
  model: string
  /** Per-provider API keys, only ever read in main. */
  credentials: Partial<Record<ProviderName, string>>
}

function settingsFile(): string {
  return join(app.getPath('userData'), 'settings.json')
}

let stored: StoredSettings = {
  theme: DEFAULT_SETTINGS.theme,
  provider: DEFAULT_AGENT_SETTINGS.provider,
  model: DEFAULT_AGENT_SETTINGS.model,
  credentials: {},
}

/**
 * The environment wins over the stored preference, for both the provider and
 * the key. That is what makes a second backend testable without clicking
 * through a dialog first, and it is the only sane place for a key on a machine
 * that has one in its shell already. Which variable each provider reads is in
 * `shared/provider`, because the settings dialog has to name it.
 */

function envProvider(): ProviderName | null {
  const name = process.env['LAYERS_PROVIDER']
  return isProviderName(name) ? name : null
}

/** The credential in force for a provider, and where it came from. */
function credential(provider: ProviderName): { key: string | null; source: KeySource } {
  const variable = PROVIDER_ENV_KEYS[provider]
  const fromEnv = variable === '' ? undefined : process.env[variable]
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    return { key: fromEnv.trim(), source: 'environment' }
  }
  const saved = stored.credentials[provider]
  if (typeof saved === 'string' && saved.trim() !== '') {
    return { key: saved.trim(), source: 'stored' }
  }
  return { key: null, source: 'none' }
}

/** The agent preference as the renderer sees it — never the key itself. */
function agentSettings(): AgentSettings {
  const override = envProvider()
  const provider = override ?? stored.provider
  const model = process.env['LAYERS_MODEL']?.trim() ?? (override === null ? stored.model : '')
  return {
    provider,
    model,
    // A provider that needs no key is never reported as missing one.
    key: needsKey(provider) ? credential(provider).source : 'environment',
    overridden: override !== null,
  }
}

export function currentSettings(): Settings {
  return { theme: stored.theme, agent: agentSettings() }
}

/**
 * What a turn actually runs with: the provider, its resolved model, and its
 * key. Main-only, and read at the start of every turn rather than captured —
 * changing the provider takes effect on the next message, not the next launch.
 */
export interface ResolvedProvider {
  readonly provider: ProviderName
  readonly model: string
  readonly apiKey: string | null
}

export function resolvedProvider(): ResolvedProvider {
  const settings = agentSettings()
  return {
    provider: settings.provider,
    model: settings.model === '' ? PROVIDER_MODELS[settings.provider] : settings.model,
    apiKey: credential(settings.provider).key,
  }
}

export async function loadSettings(): Promise<Settings> {
  try {
    const parsed: unknown = JSON.parse(await readFile(settingsFile(), 'utf8'))
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>
      const credentials: Partial<Record<ProviderName, string>> = {}
      const saved = record['credentials']
      if (typeof saved === 'object' && saved !== null) {
        for (const [name, value] of Object.entries(saved)) {
          if (isProviderName(name) && typeof value === 'string') credentials[name] = value
        }
      }
      stored = {
        theme: isThemePreference(record['theme']) ? record['theme'] : DEFAULT_SETTINGS.theme,
        provider: isProviderName(record['provider'])
          ? record['provider']
          : DEFAULT_AGENT_SETTINGS.provider,
        model: typeof record['model'] === 'string' ? record['model'] : '',
        credentials,
      }
    }
  } catch {
    stored = {
      theme: DEFAULT_SETTINGS.theme,
      provider: DEFAULT_AGENT_SETTINGS.provider,
      model: DEFAULT_AGENT_SETTINGS.model,
      credentials: {},
    }
  }
  nativeTheme.themeSource = stored.theme
  return currentSettings()
}

async function persist(): Promise<void> {
  try {
    const file = settingsFile()
    await writeFile(file, `${JSON.stringify(stored, null, 2)}\n`, 'utf8')
    // This file can hold an API key, so it is not world-readable. Applied after
    // the write because the mode only takes on creation.
    await chmod(file, 0o600)
  } catch {
    /* A preference that failed to save is not worth failing the app over. */
  }
}

export function registerSettingsIpc(): void {
  ipcMain.handle(SETTINGS_CHANNELS.get, () => currentSettings())

  ipcMain.handle(SETTINGS_CHANNELS.setTheme, async (_event, theme: unknown) => {
    if (!isThemePreference(theme)) throw new Error('unknown theme preference')
    stored = { ...stored, theme: theme satisfies ThemePreference }
    nativeTheme.themeSource = theme
    await persist()
    return currentSettings()
  })

  ipcMain.handle(SETTINGS_CHANNELS.setProvider, async (_event, choice: unknown) => {
    if (!isProviderChoice(choice)) throw new Error('unknown provider choice')
    const { provider, model } = choice satisfies ProviderChoice
    stored = { ...stored, provider, model: model.trim() }
    await persist()
    return currentSettings()
  })

  /**
   * The key goes one way only. It arrives from the dialog, is stored, and is
   * never sent back — `Settings.agent.key` says whether one exists and where it
   * came from, which is all the UI can usefully show.
   */
  ipcMain.handle(SETTINGS_CHANNELS.setApiKey, async (_event, provider: unknown, key: unknown) => {
    if (!isProviderName(provider)) throw new Error('unknown provider')
    if (typeof key !== 'string') throw new Error('key must be a string')
    const credentials = { ...stored.credentials }
    if (key.trim() === '') delete credentials[provider]
    else credentials[provider] = key.trim()
    stored = { ...stored, credentials }
    await persist()
    return currentSettings()
  })
}
