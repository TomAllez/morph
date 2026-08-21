import { app, ipcMain, nativeTheme } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  SETTINGS_CHANNELS,
  isThemePreference,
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
 */

function settingsFile(): string {
  return join(app.getPath('userData'), 'settings.json')
}

let current: Settings = DEFAULT_SETTINGS

export function currentSettings(): Settings {
  return current
}

export async function loadSettings(): Promise<Settings> {
  try {
    const parsed: unknown = JSON.parse(await readFile(settingsFile(), 'utf8'))
    if (typeof parsed === 'object' && parsed !== null) {
      const theme = (parsed as { theme?: unknown }).theme
      current = { theme: isThemePreference(theme) ? theme : DEFAULT_SETTINGS.theme }
    }
  } catch {
    current = DEFAULT_SETTINGS
  }
  nativeTheme.themeSource = current.theme
  return current
}

async function persist(): Promise<void> {
  try {
    await writeFile(settingsFile(), `${JSON.stringify(current, null, 2)}\n`, 'utf8')
  } catch {
    /* A preference that failed to save is not worth failing the app over. */
  }
}

export function registerSettingsIpc(): void {
  ipcMain.handle(SETTINGS_CHANNELS.get, () => current)

  ipcMain.handle(SETTINGS_CHANNELS.setTheme, async (_event, theme: unknown) => {
    if (!isThemePreference(theme)) throw new Error('unknown theme preference')
    current = { ...current, theme: theme satisfies ThemePreference }
    nativeTheme.themeSource = theme
    await persist()
    return current
  })
}
