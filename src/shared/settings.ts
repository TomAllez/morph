export type ThemePreference = 'system' | 'light' | 'dark'

export interface Settings {
  readonly theme: ThemePreference
}

export const DEFAULT_SETTINGS: Settings = { theme: 'system' }

export const SETTINGS_CHANNELS = {
  get: 'settings:get',
  setTheme: 'settings:setTheme',
} as const

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark'
}
