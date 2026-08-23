import type { AgentEvent } from './agent'
import type { RotatedConversation, StoredMessage } from './conversation'
import type { DocumentTree } from './documents'
import type { AttachedFile } from './files'
import type { Wiring } from './wiring'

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
  BuildStep,
  PanelCatalogEntry,
  PanelDescriptor,
  PanelHttpRequest,
  PanelHttpResponse,
  PanelInvocation,
  PanelLogLevel,
  PanelManifest,
  PanelProgress,
} from './panel'
import type { ProviderChoice, Settings, ThemePreference } from './settings'
import type { ProviderName } from './provider'

/** App-level preferences. They follow the user, not the project. */
export interface SettingsBridge {
  get(): Promise<Settings>
  setTheme(theme: ThemePreference): Promise<Settings>
  /** Which backend answers, and which model (DESIGN §11). */
  setProvider(choice: ProviderChoice): Promise<Settings>
  /**
   * Store a provider's API key, or clear it with an empty string.
   *
   * One way only. The key goes to main and stays there; what comes back says
   * whether one exists and where it was found, never what it is.
   */
  setApiKey(provider: ProviderName, key: string): Promise<Settings>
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
  /**
   * Record a line in a panel's log (DESIGN §7).
   *
   * The panel id comes from the frame that sent the message, not from the
   * message: a panel must not be able to write into another panel's log, which
   * is the same attribution rule `request` follows.
   */
  log(id: string, level: PanelLogLevel, text: string): Promise<void>
  /**
   * Open a link from a panel in the OS browser. The frame may neither navigate
   * nor open a window, so this is its only exit; main vets the URL and rejects
   * anything that is not http(s).
   */
  openExternal(url: string): Promise<void>
  /**
   * One HTTP call made by the host for a panel (DESIGN §4, rung 2).
   *
   * The frame has no network — a `fetch` from `layers-panel://` is a
   * cross-origin request nothing on the internet will answer — so the host makes
   * the call instead, against the allowlist in that panel's manifest. The id
   * says who is asking; main re-reads the grant and decides.
   */
  request(id: string, request: PanelHttpRequest): Promise<PanelHttpResponse>
  /** Hand a panel's return value back to whoever invoked the action. */
  actionResult(call: string, value: string | null, error: string | null): Promise<void>
  getState(id: string): Promise<Record<string, unknown>>
  setState(id: string, patch: Record<string, unknown>): Promise<void>
  /** Send a follow-up to the builder that made this panel. */
  revise(projectPath: string, id: string, instruction: string): Promise<void>
  /** That panel's own build conversation. */
  transcript(projectPath: string, id: string): Promise<readonly StoredMessage[]>
  /**
   * The last build's steps, as they were streamed. The live stream is the same
   * lines; this is what is left of them after a reload.
   */
  buildSteps(projectPath: string, id: string): Promise<readonly BuildStep[]>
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
import type { Project, ProjectDataSummary, Resolution } from './project'

/**
 * The documents a project is about — what the rail draws (DESIGN §14).
 *
 * Read-only: the rail lists and routes, and every way of *changing* what is in
 * the project already has a door (`files.attach`, `files.pick`, or the user's own
 * file manager). Giving the rail a delete would be this app reaching past what
 * it authored, which §9 rules out for the root.
 */
export interface DocumentsBridge {
  list(projectPath: string): Promise<DocumentTree>
  /** Start watching this project's root, so `onChanged` begins firing. */
  watch(projectPath: string): Promise<void>
  /**
   * Fires when the root changed, whoever changed it — a drop, an agent, or a
   * `git pull` in another terminal. Carries no payload: the rail re-reads, which
   * cannot drift from the directory the way a patch could.
   */
  onChanged(handler: () => void): () => void
  /** The routing overrides someone chose, from `.layers/wiring.json` (§14). */
  wiring(projectPath: string): Promise<Wiring>
  /**
   * Record that this document opens in this panel — what "Open with…" writes.
   *
   * A plain double-click deliberately does not reach this: a panel's declared
   * format is a claim about what it can do, not a decision about where your
   * documents go.
   */
  bindDocument(projectPath: string, relativePath: string, panelId: string): Promise<Wiring>
}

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
  /**
   * End this conversation and begin another: the thread is moved into
   * `conversation/archive/`, and the agent's session is dropped so the next
   * message starts genuinely fresh.
   *
   * Panels, layouts and per-panel transcripts are untouched — the conversation
   * is the session, the panels are the work.
   */
  startNew(projectPath: string): Promise<RotatedConversation>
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
  /**
   * Delete everything Layers wrote — panels, transcripts, versions, state,
   * conversation and archives, layouts, digest — and leave a working, empty
   * project behind.
   *
   * Not a folder delete: the user's own files sit at the project root, outside
   * `.layers/`, and are not this app's to remove.
   */
  reset(projectPath: string): Promise<ProjectDataSummary>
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
  readonly documents: DocumentsBridge
}

/** The single global the preload script installs. */
export const BRIDGE_KEY = 'layers'
