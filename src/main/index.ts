import { app, BrowserWindow, nativeTheme, shell } from 'electron'
import { join } from 'node:path'
import { registerProjectIpc } from './projects'
import { registerPanelIpc, registerPanelScheme, servePanels } from './panelRuntime'
import { registerAgentIpc } from './agent'
import { registerFilesIpc } from './files'
import { loadSettings, registerSettingsIpc } from './settings'
import { registerWorkspaceIpc } from './workspace'

// Must run before the app is ready, so the scheme has its privileges.
registerPanelScheme()

const RENDERER_DEV_URL = process.env['ELECTRON_RENDERER_URL']

/**
 * The window's own background, painted before the renderer has drawn anything.
 * Kept in step with the OS scheme so launching in light mode never flashes dark.
 * These two values are the `--canvas` token from index.css, in sRGB.
 */
const CANVAS_LIGHT = '#fbfbfc'
const CANVAS_DARK = '#16161a'

function canvasColor(): string {
  return nativeTheme.shouldUseDarkColors ? CANVAS_DARK : CANVAS_LIGHT
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: canvasColor(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  // Avoid a flash of unstyled window while the renderer boots.
  win.once('ready-to-show', () => win.show())

  // Follow the OS if it changes scheme while we're running.
  const syncBackground = (): void => {
    if (!win.isDestroyed()) win.setBackgroundColor(canvasColor())
  }
  nativeTheme.on('updated', syncBackground)
  win.on('closed', () => nativeTheme.off('updated', syncBackground))

  // The shell never navigates away from itself: external links go to the OS
  // browser, and in-place navigation to anything else is refused outright.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    const isDevServer = RENDERER_DEV_URL !== undefined && url.startsWith(RENDERER_DEV_URL)
    if (!isDevServer) event.preventDefault()
  })

  if (RENDERER_DEV_URL !== undefined) {
    void win.loadURL(RENDERER_DEV_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

void app.whenReady().then(async () => {
  await loadSettings()
  registerSettingsIpc()
  servePanels()
  registerWorkspaceIpc()
  registerFilesIpc(() => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null)
  registerAgentIpc(() => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null)
  registerPanelIpc(() => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null)
  registerProjectIpc(() => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null)
  createWindow()

  // macOS keeps the app alive with no windows; re-create one on reactivation.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
