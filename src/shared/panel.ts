/**
 * The panel runtime boundary.
 *
 * A panel is a directory whose `panel.jsx` default-exports a React component
 * (DESIGN §3). It runs in a sandboxed frame on the `layers-panel://` scheme, so
 * it is cross-origin to the shell and can only talk through these messages.
 */

import type { PanelIcon } from './panelIcons'

export const PANEL_SCHEME = 'layers-panel'

/** Slug rules for a panel id. Enforced in main before any path is joined. */
export const PANEL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

export interface PanelDescriptor {
  readonly id: string
  readonly title: string
}

/**
 * One declaration, two projections: the shell renders it as a control, and the
 * workspace MCP server exposes it as a tool (DESIGN §3). Both reach the same
 * handler, so the two surfaces cannot drift.
 */
export interface PanelAction {
  readonly name: string
  readonly title: string
  /** Rendered control, or false for agent-only actions. */
  readonly control: { readonly as: 'button' } | { readonly as: 'select'; readonly arg: string; readonly options: readonly string[] } | false
}

/**
 * One value a panel is given from outside (DESIGN §3).
 *
 * One narrow slice of §3's declared `inputs` is implemented: a single input named
 * `document`, of type `file`, whose `accepts` names the extensions the panel can
 * open. That is what routes a double-click in the document rail (§14).
 *
 * Declared as `inputs` rather than as an `opens` field of its own on purpose. §3
 * already names this edge, and §14's own lesson was that `outputs` and
 * `mcp.resources` were one idea twice — `manifest.json` commits, so an ad-hoc
 * field is the one whose later renaming costs a migration in someone else's repo.
 * Implementing a slice of the real thing leaves nothing to unpick when the rest
 * of the binding graph lands.
 */
export interface PanelInput {
  readonly name: string
  readonly type: 'file'
  /**
   * Extensions this panel can open, lowercased and dot-led (`.csv`).
   *
   * Bare extensions, never paths or `**` globs. A routing key wants to be the
   * thing a person already sees in the rail; a path pattern would let a panel
   * claim a *location*, which is a different and much larger claim.
   */
  readonly accepts: readonly string[]
}

/**
 * How far past its frame a panel may reach (DESIGN §4).
 *
 * Empty by default, and empty is the honest default: a panel is frontend until
 * something says otherwise, and what it says is written down where it can be
 * read, diffed and revoked — the same bargain `dependencies` makes.
 *
 * Entries are bare hostnames, optionally led by `*.`. No scheme (https, or http
 * on localhost) and no port, because a grant names who a panel may talk to and a
 * port is not an identity.
 *
 * The two are deliberately not one grant. `net` is *brokered*: the host makes the
 * call, so no third-party code runs and no credential is spent. `embed` lets the
 * frame load a page itself, which means running someone else's scripts inside
 * the panel. Being allowed to read an API is not being allowed to do that.
 */
export interface PanelPermissions {
  /** Hosts the host will fetch from on this panel's behalf. */
  readonly net: readonly string[]
  /** Hosts this panel may show in an `<Embed>`. */
  readonly embed: readonly string[]
  /**
   * Whether this panel may drive a real browser surface (DESIGN §4).
   *
   * Deliberately a boolean and not a list. `net` and `embed` are allowlists
   * because the panel names where it is going; a browser goes wherever the
   * person using it clicks, so a list would read tighter than it is — the worst
   * property a grant can have. It is therefore the heaviest thing a panel can
   * declare, and it says so plainly rather than hiding inside `embed`.
   */
  readonly browse: boolean
}

/** Where a panel wants its browser surface, in its own frame's coordinates. */
export interface BrowserRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** What the surface is currently doing, reported back so the panel can draw chrome. */
export interface BrowserState {
  readonly url: string
  readonly title: string
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly error: string | null
}

/** One brokered call, as the panel asks for it. */
export interface PanelHttpRequest {
  readonly url: string
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}

/** What comes back. `error` is set for refusals and transport failures alike. */
export interface PanelHttpResponse {
  /** Null when the call never reached a server. */
  readonly status: number | null
  readonly ok: boolean
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | null
  readonly error: string | null
}

export interface PanelManifest {
  readonly id: string
  readonly title: string
  /**
   * How this panel is recognised in the dock. Declared by the builder, which is
   * the only party that knows what the panel turned out to be — a title is
   * chosen before the work, an icon after it.
   *
   * Drawn from a closed set (`PANEL_ICONS`), never a free string: see
   * `panelIcons.ts` for why.
   */
  readonly icon: PanelIcon
  readonly actions: readonly PanelAction[]
  /** Values supplied from outside — today, the document this panel opens. */
  readonly inputs: readonly PanelInput[]
  /**
   * npm packages this panel imports. Installed once into a store shared by every
   * panel, pinned to the version first resolved (DESIGN §5). Declaring it here
   * rather than inferring it from the source keeps the dependency surface
   * something you can read, diff, and review.
   */
  readonly dependencies: readonly string[]
  /** Hosts this panel may reach, and hosts it may embed. Empty unless declared. */
  readonly permissions: PanelPermissions
}

/**
 * One panel as the dock sees it (DESIGN §7).
 *
 * Deliberately not `PanelSummary`: that carries the panel's whole persisted
 * state for the agent's benefit, and sending it to the renderer on every rescan
 * would push kilobytes across the bridge to draw a 16px icon.
 *
 * Note what is absent — whether the panel is *open*. The layout is the authority
 * on that and the renderer already holds it; shipping it here too would give the
 * dock two sources of truth that could disagree mid-render.
 */
export interface PanelCatalogEntry {
  readonly id: string
  readonly title: string
  readonly icon: PanelIcon
  /** False while the builder is still working — the dock shows it as pending. */
  readonly built: boolean
}

/** Frame → host. */
export type PanelOutbound =
  | { readonly type: 'ready' }
  | { readonly type: 'error'; readonly message: string }
  | { readonly type: 'state:get' }
  | { readonly type: 'state:set'; readonly patch: Record<string, unknown> }
  | { readonly type: 'file:get'; readonly path: string }
  | { readonly type: 'bytes:get'; readonly path: string }
  /**
   * Open a URL in the OS browser.
   *
   * The frame can neither navigate nor open a window — its sandbox grants
   * neither, which is why a panel's `<a target="_blank">` does nothing at all.
   * This is the one sanctioned way out, and it is a request rather than an act:
   * main decides what a panel is allowed to open (`externalLink.ts`).
   */
  | { readonly type: 'open:external'; readonly url: string }
  /**
   * Ask the host to make an HTTP call (DESIGN §4, rung 2).
   *
   * The frame's `connect-src` is `'none'` and stays that way, so this is not a
   * convenience over `fetch` — it is the only shape that works. A `fetch` from
   * the frame is a cross-origin request from `layers-panel://`, which no API
   * will ever answer. The host has no origin, so it has no CORS.
   *
   * `id` correlates the reply: unlike a file read, two calls to the same URL are
   * two different questions, so the path cannot be the key.
   */
  | { readonly type: 'net:request'; readonly id: number; readonly request: PanelHttpRequest }
  /**
   * Place a browser surface over a rectangle of this panel (DESIGN §4).
   *
   * The panel does not get to *create* one — it says where and what, and the
   * shell renders it. That is the whole reason this is a message rather than an
   * element: a real browsing context is not something generated code should be
   * able to conjure, and the frame could not host one anyway (a page that sends
   * X-Frame-Options refuses to be a frame at all, which is what `<Embed>` runs
   * into). The shell's surface is top-level, so nothing refuses it.
   *
   * A null rect means "not on screen right now" — unmounted, scrolled away, or
   * behind a tab. The surface keeps its history; it simply stops being drawn.
   */
  | {
      readonly type: 'browser:place'
      readonly surface: string
      readonly url: string
      readonly rect: BrowserRect | null
    }
  | {
      readonly type: 'browser:act'
      readonly surface: string
      readonly action: 'back' | 'forward' | 'reload' | 'stop' | 'navigate'
      readonly url?: string
    }
  /** Done with it. The surface and its history are discarded. */
  | { readonly type: 'browser:release'; readonly surface: string }
  /** Read the page the surface is currently showing. */
  | {
      readonly type: 'browser:read'
      readonly surface: string
      readonly call: string
      readonly as: 'html' | 'text'
    }
  /**
   * One line for this panel's log (DESIGN §7).
   *
   * Separate from `error` above, which is a *verdict* — it settles the panel as
   * failed and triggers a rollback. This one records and changes nothing, so a
   * panel can say what it decided without that reading as a failure.
   */
  | { readonly type: 'log'; readonly level: PanelLogLevel; readonly text: string }
  /** What an action handler returned, for the caller that is waiting on it. */
  | {
      readonly type: 'action:result'
      readonly call: string
      readonly value: string | null
      readonly error: string | null
    }

/** Host → frame. */
export type PanelInbound =
  | { readonly type: 'state'; readonly value: Record<string, unknown> }
  /**
   * A declared input, supplied or changed (DESIGN §3, §17 #2).
   *
   * Reactive rather than snapshot-at-spawn: the panel is already mounted when a
   * document is routed to it, so a value that only arrived at mount would mean
   * re-creating the frame to open a second file — and that discards the panel's
   * scroll, its selection, and its warm caches to deliver a string.
   *
   * The shape is general and the wiring is narrow: `document` is the only name
   * supplied today, so §14's binding graph subsumes this rather than competing
   * with it.
   */
  | { readonly type: 'input'; readonly name: string; readonly value: unknown }
  | {
      readonly type: 'action'
      readonly name: string
      readonly args: Record<string, unknown>
      /** Non-null when a caller is waiting for what the handler returns. */
      readonly call: string | null
    }
  | {
      readonly type: 'file'
      readonly path: string
      readonly text: string | null
      readonly error: string | null
    }
  | {
      readonly type: 'bytes'
      readonly path: string
      readonly bytes: Uint8Array | null
      readonly error: string | null
    }
  | {
      readonly type: 'net:response'
      readonly id: number
      readonly response: PanelHttpResponse
    }
  | {
      readonly type: 'browser:state'
      readonly surface: string
      readonly state: BrowserState
    }
  | {
      readonly type: 'browser:page'
      readonly call: string
      readonly content: string | null
      readonly error: string | null
    }

export const PANEL_CHANNELS = {
  create: 'panel:create',
  list: 'panel:list',
  setProject: 'panel:setProject',
  getState: 'panel:getState',
  readFile: 'panel:readFile',
  readBytes: 'panel:readBytes',
  openExternal: 'panel:openExternal',
  request: 'panel:request',
  actionResult: 'panel:actionResult',
  revise: 'panel:revise',
  transcript: 'panel:transcript',
  steps: 'panel:steps',
  setState: 'panel:setState',
  changed: 'panel:changed',
  created: 'panel:created',
  manifest: 'panel:manifest',
  accept: 'panel:accept',
  rollback: 'panel:rollback',
  invoke: 'panel:invoke',
  progress: 'panel:progress',
  log: 'panel:log',
} as const

/**
 * What a panel writes to its own log (DESIGN §7).
 *
 * `note` is the panel saying what it decided — the delimiter it sniffed, the
 * columns it found. `error` and `warn` are trouble. `mount` is the harness, and
 * carries the version, which is what makes every line beneath it attributable to
 * a particular generation of the code. `truncated` is the cap admitting what it
 * dropped: a shortened log that does not say so gets read as a complete one,
 * which is the same defect as decoding a binary file as utf8 — not an error,
 * just plausible-looking wrong data, believed.
 */
export type PanelLogLevel = 'note' | 'warn' | 'error'
export type PanelLogKind = PanelLogLevel | 'mount' | 'truncated' | 'banner'

export interface PanelLogEntry {
  readonly at: string
  readonly kind: PanelLogKind
  readonly text: string
}

/**
 * One thing the builder did, streamed to the panel while it works and written
 * to `steps.jsonl` on the way past.
 *
 * Still not the transcript. `transcript.jsonl` is the record of what was asked
 * and what came back, and folding every Grep into it would bury that — so these
 * are kept separately and replaced by the next build, one run's worth.
 *
 * They were held nowhere at all until a reload proved that wrong: the account
 * of a build that *failed* is the thing you most want to read afterwards, and
 * it was exactly what disappeared, leaving an instruction, an error and no
 * evidence in between.
 *
 * `at` is seconds since the build started, which is what makes the answer
 * legible: a stall shows up as a gap between steps, not as a wall of text.
 */
export interface BuildStep {
  readonly at: number
  readonly kind: 'start' | 'text' | 'tool' | 'error' | 'done'
  readonly text: string
}

export interface PanelProgress {
  readonly id: string
  readonly step: BuildStep
}

/**
 * An action invoked from outside the renderer — the workspace MCP server calling
 * what a panel declared (DESIGN §10). It takes the identical path to the frame
 * as a click on the rendered control, which is the whole point of §3: one
 * declaration, one handler, two callers.
 */
export interface PanelInvocation {
  readonly id: string
  readonly name: string
  readonly args: Record<string, unknown>
  /**
   * Correlates the handler's return value back to the caller, or null when
   * nobody is waiting — a click on the rendered control.
   *
   * An action used to be fire-and-forget on the grounds that it mutates the
   * panel and the result is on screen. That holds for a button; it does not
   * hold for an action whose whole purpose is to answer a question (DESIGN §13).
   */
  readonly call: string | null
}
