import {
  DEFAULT_AGENT_SETTINGS,
  isProviderName,
  type AgentSettings,
  type ProviderName,
} from './provider'

export type ThemePreference = 'system' | 'light' | 'dark'

export interface Settings {
  readonly theme: ThemePreference
  /** Which backend runs a turn, and whether it is usable (DESIGN §11). */
  readonly agent: AgentSettings
}

export const DEFAULT_SETTINGS: Settings = { theme: 'system', agent: DEFAULT_AGENT_SETTINGS }

export const SETTINGS_CHANNELS = {
  get: 'settings:get',
  setTheme: 'settings:setTheme',
  setProvider: 'settings:setProvider',
  setApiKey: 'settings:setApiKey',
} as const

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}

/** What the renderer may change about the agent. The key travels separately. */
export interface ProviderChoice {
  readonly provider: ProviderName
  readonly model: string
}

export function isProviderChoice(value: unknown): value is ProviderChoice {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { provider?: unknown; model?: unknown }
  return isProviderName(candidate.provider) && typeof candidate.model === 'string'
}
