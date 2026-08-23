import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { BRIDGE_KEY, type LayersBridge } from '../shared/bridge'
import { AGENT_CHANNELS, type AgentEvent } from '../shared/agent'
import { CONVERSATION_CHANNELS } from '../shared/conversation'
import { DOCUMENTS_CHANNELS } from '../shared/documents'
import { FILES_CHANNELS } from '../shared/files'
import { LAYOUT_CHANNELS } from '../shared/layout'
import {
  PANEL_CHANNELS,
  type PanelDescriptor,
  type PanelInvocation,
  type PanelProgress,
} from '../shared/panel'
import { SETTINGS_CHANNELS } from '../shared/settings'
import { PROJECT_CHANNELS } from '../shared/project'
import { WIRING_CHANNELS } from '../shared/wiring'

/**
 * Electron wraps handler failures as
 * `Error invoking remote method 'x': Error: <message>`. Unwrap so the renderer
 * can show what actually went wrong.
 */
async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    const cleaned = raw.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '')
    throw new Error(cleaned)
  }
}

// Nothing from Electron or Node is handed through raw — the renderer only ever
// sees this object, and every future capability arrives as an explicit member.
const bridge: LayersBridge = {
  platform: process.platform,
  versions: {
    electron: process.versions['electron'] ?? 'unknown',
    chrome: process.versions['chrome'] ?? 'unknown',
    node: process.versions['node'] ?? 'unknown',
  },
  projects: {
    resolve: (input) => invoke(PROJECT_CHANNELS.resolve, input),
    open: (path) => invoke(PROJECT_CHANNELS.open, path),
    browse: () => invoke(PROJECT_CHANNELS.browse),
    recents: () => invoke(PROJECT_CHANNELS.recents),
    lastOpened: () => invoke(PROJECT_CHANNELS.lastOpened),
    reset: (projectPath) => invoke(PROJECT_CHANNELS.reset, projectPath),
  },
  agent: {
    send: (projectPath, prompt) => invoke(AGENT_CHANNELS.send, projectPath, prompt),
    cancel: (projectPath) => invoke(AGENT_CHANNELS.cancel, projectPath),
    onEvent: (handler) => {
      const listener = (_event: unknown, payload: unknown): void => {
        handler(payload as AgentEvent)
      }
      ipcRenderer.on(AGENT_CHANNELS.event, listener)
      return () => ipcRenderer.removeListener(AGENT_CHANNELS.event, listener)
    },
  },
  files: {
    pathFor: (file) => webUtils.getPathForFile(file),
    attach: (projectPath, paths) => invoke(FILES_CHANNELS.attach, projectPath, [...paths]),
    pick: (projectPath) => invoke(FILES_CHANNELS.pick, projectPath),
  },
  settings: {
    get: () => invoke(SETTINGS_CHANNELS.get),
    setTheme: (theme) => invoke(SETTINGS_CHANNELS.setTheme, theme),
    setProvider: (choice) => invoke(SETTINGS_CHANNELS.setProvider, choice),
    setApiKey: (provider, key) => invoke(SETTINGS_CHANNELS.setApiKey, provider, key),
  },
  panels: {
    setProject: (projectPath) => invoke(PANEL_CHANNELS.setProject, projectPath),
    create: (projectPath, title) => invoke(PANEL_CHANNELS.create, projectPath, title),
    list: (projectPath) => invoke(PANEL_CHANNELS.list, projectPath),
    revise: (projectPath, id, instruction) =>
      invoke(PANEL_CHANNELS.revise, projectPath, id, instruction),
    transcript: (projectPath, id) => invoke(PANEL_CHANNELS.transcript, projectPath, id),
    buildSteps: (projectPath, id) => invoke(PANEL_CHANNELS.steps, projectPath, id),
    manifest: (id) => invoke(PANEL_CHANNELS.manifest, id),
    accept: (id) => invoke(PANEL_CHANNELS.accept, id),
    rollback: (id) => invoke(PANEL_CHANNELS.rollback, id),
    readFile: (path) => invoke(PANEL_CHANNELS.readFile, path),
    readBytes: (path) => invoke(PANEL_CHANNELS.readBytes, path),
    log: (id, level, text) => invoke(PANEL_CHANNELS.log, id, level, text),
    openExternal: (url) => invoke(PANEL_CHANNELS.openExternal, url),
    request: (id, request) => invoke(PANEL_CHANNELS.request, id, request),
    actionResult: (call, value, error) =>
      invoke(PANEL_CHANNELS.actionResult, call, value, error),
    getState: (id) => invoke(PANEL_CHANNELS.getState, id),
    setState: (id, patch) => invoke(PANEL_CHANNELS.setState, id, patch),
    onCreated: (handler) => {
      const listener = (_event: unknown, panel: unknown): void => {
        handler(panel as PanelDescriptor)
      }
      ipcRenderer.on(PANEL_CHANNELS.created, listener)
      return () => ipcRenderer.removeListener(PANEL_CHANNELS.created, listener)
    },
    onChanged: (handler) => {
      const listener = (_event: unknown, id: unknown): void => {
        if (typeof id === 'string') handler(id)
      }
      ipcRenderer.on(PANEL_CHANNELS.changed, listener)
      return () => ipcRenderer.removeListener(PANEL_CHANNELS.changed, listener)
    },
    onInvoke: (handler) => {
      const listener = (_event: unknown, invocation: unknown): void => {
        handler(invocation as PanelInvocation)
      }
      ipcRenderer.on(PANEL_CHANNELS.invoke, listener)
      return () => ipcRenderer.removeListener(PANEL_CHANNELS.invoke, listener)
    },
    onProgress: (handler) => {
      const listener = (_event: unknown, progress: unknown): void => {
        handler(progress as PanelProgress)
      }
      ipcRenderer.on(PANEL_CHANNELS.progress, listener)
      return () => ipcRenderer.removeListener(PANEL_CHANNELS.progress, listener)
    },
  },
  layout: {
    load: (projectPath) => invoke(LAYOUT_CHANNELS.load, projectPath),
    save: (projectPath, layout) => invoke(LAYOUT_CHANNELS.save, projectPath, layout),
  },
  documents: {
    list: (projectPath) => invoke(DOCUMENTS_CHANNELS.list, projectPath),
    watch: (projectPath) => invoke(DOCUMENTS_CHANNELS.watch, projectPath),
    onChanged: (handler) => {
      const listener = (): void => {
        handler()
      }
      ipcRenderer.on(DOCUMENTS_CHANNELS.changed, listener)
      return () => ipcRenderer.removeListener(DOCUMENTS_CHANNELS.changed, listener)
    },
    wiring: (projectPath) => invoke(WIRING_CHANNELS.load, projectPath),
    bindDocument: (projectPath, relativePath, panelId) =>
      invoke(WIRING_CHANNELS.bindDocument, projectPath, relativePath, panelId),
  },
  conversation: {
    load: (projectPath) => invoke(CONVERSATION_CHANNELS.load, projectPath),
    append: (projectPath, message) =>
      invoke(CONVERSATION_CHANNELS.append, projectPath, message),
    startNew: (projectPath) => invoke(CONVERSATION_CHANNELS.startNew, projectPath),
  },
}

contextBridge.exposeInMainWorld(BRIDGE_KEY, bridge)
