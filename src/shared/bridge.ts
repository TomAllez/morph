import type { AgentEvent } from './agent'
import type { StoredMessage } from './conversation'
import type { AttachedFile } from './files'

/** Files brought into the conversation and copied into the project. */
export interface FilesBridge {
  /**
   * The real path behind a dropped `File`. `File.path` was removed in Electron
   * 32, so this goes through `webUtils` in the preload.
   */
  pathFor(file: File): string
  attach(projectPath: string, paths: readonly string[]): Promise<readonly AttachedFile[]>
  /**
   * Native file picker, then the same copy `attach` does — so browsing to a file
   * and dropping it land in exactly the same place. Empty if dismissed.
   *
   * Picks *and* attaches in one call, unlike `projects.browse`, which only fills
   * the composer. The difference is what confirmation means: choosing a folder to
   * link is a decision worth showing the verb for first, whereas choosing files
   * in a dialog titled "Add files" already *is* the confirmation.
   */
  pick(projectPath: string): Promise<readonly AttachedFile[]>
}

/** Talking to the agent. Events are ours, not any provider's (DESIGN §9). */
export interface AgentBridge {
  /** Starts a turn and resolves with its id; follow it through `onEvent`. */
  send(projectPath: string, prompt: string): Promise<string>
  cancel(projectPath: string): Promise<void>
  onEvent(handler: (event: AgentEvent) => void): () => void
}
import type { WorkspaceLayout } from './layout'
import type {
  PanelCatalogEntry,
  PanelDescriptor,
  PanelInvocation,
  PanelManifest,
  PanelProgress,
} from './panel'
import type { Settings, ThemePreference } from './settings'

/** App-level preferences. They follow the user, not the project. */
export interface SettingsBridge {
  get(): Promise<Settings>
  setTheme(theme: ThemePreference): Promise<Settings>
}

/** Creating, serving, and persisting panels (DESIGN §3). */
export interface PanelsBridge {
  /** Point the `layers-panel://` handler at the open project. */
  setProject(projectPath: string): Promise<void>
  create(projectPath: string, title: string): Promise<PanelDescriptor>
  /**
   * Every panel the project has on disk, open or not — what the dock is built
   * from. Rescanned rather than pushed, so it cannot drift from the directory.
   */
  list(projectPath: string): Promise<readonly PanelCatalogEntry[]>
  /** Read a project file for a panel. The frame itself has no filesystem. */
  readFile(path: string): Promise<{ text: string | null; error: string | null }>
  /** The same, undecoded — for anything that is not text. */
  readBytes(path: string): Promise<{ bytes: Uint8Array | null; error: string | null }>
  getState(id: string): Promise<Record<string, unknown>>
  setState(id: string, patch: Record<string, unknown>): Promise<void>
  /** Send a follow-up to the builder that made this panel. */
  revise(projectPath: string, id: string, instruction: string): Promise<void>
  /** That panel's own build conversation. */
  transcript(projectPath: string, id: string): Promise<readonly StoredMessage[]>
  /** Declared contract for a panel, re-read whenever its files change. */
  manifest(id: string): Promise<PanelManifest>
  /** Snapshot the running source; called once a version has actually mounted. */
  accept(id: string): Promise<void>
  /** Restore the last version that mounted. False when there is none. */
  rollback(id: string): Promise<boolean>
  /** Fires when a panel's source changes on disk, whoever wrote it. */
  onChanged(handler: (id: string) => void): () => void
  /** Fires when the agent creates a panel, so the workspace can place it. */
  onCreated(handler: (panel: PanelDescriptor) => void): () => void
  /** Fires when the agent calls a declared action, to be routed to its frame. */
  onInvoke(handler: (invocation: PanelInvocation) => void): () => void
  /** Fires as a builder works, so a long build is visibly working. */
  onProgress(handler: (progress: PanelProgress) => void): () => void
}
import type { Project, Resolution } from './project'

/** Panel arrangement, persisted to `.layers/layouts/default.json`. */
export interface LayoutBridge {
  load(projectPath: string): Promise<WorkspaceLayout>
  save(projectPath: string, layout: WorkspaceLayout): Promise<void>
}

/**
 * The project's conversation, persisted to `.layers/conversation/thread.jsonl`.
 * Stateless by design: the project path travels with each call, so main holds no
 * hidden notion of "the current project".
 */
export interface ConversationBridge {
  load(projectPath: string): Promise<readonly StoredMessage[]>
  append(projectPath: string, message: StoredMessage): Promise<void>
}

/**
 * Everything the renderer can ask the host to do about projects. Each method is
 * an explicit, typed capability — the renderer never touches the filesystem, and
 * main re-validates every path it is handed.
 */
export interface ProjectsBridge {
  /** Classify what's typed: open / link / create / error, plus completions. */
  resolve(input: string): Promise<Resolution>
  /** Open a folder as a project, creating it and/or `.layers/` if needed. */
  open(path: string): Promise<Project>
  /** Native folder picker. Resolves to null if dismissed. */
  browse(): Promise<Resolution | null>
  /** Most-recent-first, pruned of folders that no longer exist. */
  recents(): Promise<readonly Project[]>
  /** The project to restore on launch, or null for a cold start. */
  lastOpened(): Promise<Project | null>
}

/**
 * The renderer's entire view of the host. Implemented by the preload script and
 * exposed on `window.layers`; consumed by the renderer through the same type.
 *
 * Deliberately free of Node types so both sides can import it.
 */
export interface LayersBridge {
  readonly platform: string
  readonly versions: {
    readonly electron: string
    readonly chrome: string
    readonly node: string
  }
  readonly projects: ProjectsBridge
  readonly conversation: ConversationBridge
  readonly layout: LayoutBridge
  readonly panels: PanelsBridge
  readonly settings: SettingsBridge
  readonly agent: AgentBridge
  readonly files: FilesBridge
}

/** The single global the preload script installs. */
export const BRIDGE_KEY = 'layers'
