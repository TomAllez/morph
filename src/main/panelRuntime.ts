import { app, dialog, ipcMain, net, protocol, shell, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  PANEL_CHANNELS,
  PANEL_ID_PATTERN,
  PANEL_SCHEME,
  type PanelCatalogEntry,
  type PanelDescriptor,
  type PanelPermissions,
} from '../shared/panel'
import { DEFAULT_PANEL_ICON } from '../shared/panelIcons'
import { externalUrl } from './externalLink'
import { listPanels } from './panelCatalog'
import { createPendingCalls } from './panelActions'
import { appendEvent, noteForeignEdit, recordAuthored } from './panelEdits'
import { createConsent, type ConsentDecision } from './panelConsent'
import { grantHost, readManifest } from './panelManifest'
import { readProjectBytes, readProjectFile } from './panelFiles'
import { bundlePackage, ensurePackages, installedPackages, ownerOf } from './packages'
import { brokeredRequest, brokeredUrl, embedSources } from './panelReach'
import { PanelSourceError, transformPanelSource } from './panelTransform'
import { appendPanelLog, entry } from './panelLog'
import { acceptVersion, lastGood, rollbackVersion } from './panelVersions'
import { workspacePaths } from './workspace'

/**
 * Panels are served on their own scheme, so a panel document is cross-origin to
 * the shell: it cannot touch the app's DOM or storage, and `default-src 'none'`
 * denies it the network. The only way out is postMessage to the host.
 */
export function registerPanelScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PANEL_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ])
}

/**
 * One project is open per window, so the served root is ambient rather than
 * carried in every URL. Panel ids are still validated before any path is joined
 * — the scheme must never become a way to read arbitrary files.
 */
let activeProject: string | null = null

function panelDir(id: string): string {
  if (activeProject === null) throw new Error('no project open')
  if (!PANEL_ID_PATTERN.test(id)) throw new Error(`invalid panel id: ${id}`)
  return join(workspacePaths.panels(activeProject), id)
}

/* --------------------------------------------------------------- transform -- */

async function transformPanel(id: string): Promise<string> {
  const directory = panelDir(id)
  const source = await readFile(join(directory, 'panel.jsx'), 'utf8')
  const { dependencies } = await readManifest(directory, id)
  return transformPanelSource(id, source, dependencies)
}

/**
 * Served under the same host as panels, deliberately. `layers-panel://runtime/`
 * would be a *different origin* — module scripts fetch with CORS, and custom
 * schemes do not answer preflight. Same host, no crossing, no CORS.
 *
 * The leading underscore cannot collide with a panel id: those must start
 * alphanumeric (PANEL_ID_PATTERN).
 */
const RUNTIME_PATH = '_runtime.js'
const RUNTIME_URL = `${PANEL_SCHEME}://panel/${RUNTIME_PATH}`

const sha256 = (value: string): string =>
  `'sha256-${createHash('sha256').update(value, 'utf8').digest('base64')}'`

/** Where a declared package is served from. Bundled on first request. */
const PACKAGE_PREFIX = '_pkg'

/**
 * Per panel now, because the import map carries its declared packages. The
 * document is still generated rather than stored: what a panel may import is
 * derived from its manifest every time it loads, so removing a dependency
 * actually removes the ability to import it.
 */
function panelDocument(
  dependencies: readonly string[],
  permissions: PanelPermissions,
): { html: string; csp: string } {
  const imports: Record<string, string> = {
    react: RUNTIME_URL,
    'react/jsx-runtime': RUNTIME_URL,
    'react-dom/client': RUNTIME_URL,
    '@layers/panel': RUNTIME_URL,
  }
  for (const name of dependencies) {
    imports[name] = `${PANEL_SCHEME}://panel/${PACKAGE_PREFIX}/${name}`
    // The trailing-slash form is what makes subpaths work — three's OrbitControls
    // and friends live there, and a bare-name-only map would deny them.
    imports[`${name}/`] = `${PANEL_SCHEME}://panel/${PACKAGE_PREFIX}/${name}/`
  }
  const importMap = JSON.stringify({ imports })

  // Theme tokens are injected by the host, so a panel is theme-correct without
  // knowing themes exist — the point of the `light-dark()` palette (index.css).
  const style = `
    :root { color-scheme: light dark; }
    html, body { margin: 0; height: 100%; }
    body {
      font: 13px/1.5 system-ui, sans-serif;
      color: light-dark(oklch(0.22 0.006 285), oklch(0.93 0.004 285));
      background: transparent;
      -webkit-font-smoothing: antialiased;
    }
    #panel-root { height: 100%; }
  `

  const html = `<!doctype html>
<meta charset="utf-8">
<script type="importmap">${importMap}</script>
<style>${style}</style>
<div id="panel-root"></div>
<script type="module" src="./boot.js"></script>
`

  // Derived from the manifest every load, like the import map above: revoking an
  // embed is an edit to a file, not a restart.
  const embeds = embedSources(permissions.embed)

  const csp = [
    "default-src 'none'",
    `script-src ${PANEL_SCHEME}: ${sha256(importMap)}`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    // Unchanged, and unchanged on purpose: a panel's network goes through the
    // host (`net:request`), never out of the frame. See panelReach.ts for why
    // that is the only version of this that can work at all.
    "connect-src 'none'",
    /**
     * The frame is granted `allow-forms` so that an ordinary `<form onSubmit>`
     * — an address bar, a search box, anything where Enter means something —
     * stops being blocked and logged on every keypress. This is what keeps that
     * from becoming a way out: `form-action` does **not** fall back to
     * `default-src`, so without naming it here a form could POST anywhere and
     * walk straight around `connect-src 'none'`. Handlers run; submissions go
     * nowhere.
     */
    "form-action 'none'",
    embeds.length > 0 ? `frame-src ${embeds.join(' ')}` : "frame-src 'none'",
  ].join('; ')

  return { html, csp }
}

/** Imports the panel module at the document's version token, then mounts it. */
const BOOT = `import { mount } from '@layers/panel'
const url = new URL('./panel.js', import.meta.url)
url.search = window.location.search
const module = await import(url.href)
mount(module.default)
`

/* ---------------------------------------------------------------- serving -- */

function reply(body: string, type: string, csp?: string): Response {
  const headers: Record<string, string> = {
    'content-type': type,
    'cache-control': 'no-store',
  }
  if (csp !== undefined) headers['content-security-policy'] = csp
  return new Response(body, { headers })
}

export function servePanels(): void {
  protocol.handle(PANEL_SCHEME, async (request) => {
    const url = new URL(request.url)

    try {
      const path = url.pathname.replace(/^\//, '')

      if (path === RUNTIME_PATH) {
        const file = join(app.getAppPath(), 'out', 'panel-runtime', 'runtime.js')
        return reply(await readFile(file, 'utf8'), 'text/javascript')
      }

      // Served before panel ids are considered. `_pkg` cannot collide with one:
      // PANEL_ID_PATTERN requires an alphanumeric first character.
      if (path.startsWith(`${PACKAGE_PREFIX}/`)) {
        return reply(await servePackage(path.slice(PACKAGE_PREFIX.length + 1)), 'text/javascript')
      }

      const [id, resource] = path.split('/')
      if (id === undefined || id === '') return new Response('not found', { status: 404 })

      if (resource === undefined || resource === '') {
        const manifest = await readManifest(panelDir(id), id)
        // Installed here rather than only at build time, so a project opened on
        // a machine that has never seen this package still works — it just waits
        // once. The store is shared, so it is a wait per package, not per panel.
        if (manifest.dependencies.length > 0) {
          await ensurePackages(manifest.dependencies, (message) =>
            console.log(`[layers:packages ${id}] ${message}`),
          )
        }
        const { html, csp } = panelDocument(manifest.dependencies, manifest.permissions)
        return reply(html, 'text/html', csp)
      }
      if (resource === 'boot.js') return reply(BOOT, 'text/javascript')
      if (resource === 'panel.js') return reply(await transformPanel(id), 'text/javascript')

      return new Response('not found', { status: 404 })
    } catch (error) {
      // Surfaced as a module-load failure the frame reports back as an error.
      const message =
        error instanceof PanelSourceError || error instanceof Error
          ? error.message
          : String(error)
      return reply(`throw new Error(${JSON.stringify(message)})`, 'text/javascript')
    }
  })
}

/**
 * Resolve a `_pkg/...` request to a bundle.
 *
 * The specifier is matched against what is actually installed rather than
 * parsed, because `@scope/pkg/sub` and `pkg/sub` are indistinguishable by shape.
 */
async function servePackage(specifier: string): Promise<string> {
  const trimmed = specifier.replace(/\/$/, '')
  const owner = ownerOf(trimmed, Object.keys(await installedPackages()))
  if (owner === null) {
    return `throw new Error(${JSON.stringify(`"${trimmed}" is not installed. Declare it in the panel's dependencies.`)})`
  }
  return bundlePackage(trimmed, owner)
}

/* --------------------------------------------------------------- creation -- */

const STARTER = `import { usePanelState, useAction } from '@layers/panel'

export default function Panel() {
  const [count, setCount] = usePanelState('count', 0)
  const [step, setStep] = usePanelState('step', 1)

  // Declared in manifest.json; the shell renders the controls in the header.
  useAction('reset', () => setCount(0))
  useAction('set_step', ({ size }) => setStep(Number(size)))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12 }}>
      <p style={{ margin: 0, opacity: 0.7 }}>A real panel, running in its own frame.</p>
      <button onClick={() => setCount(count + step)} style={{ alignSelf: 'flex-start' }}>
        count is {count} (+{step})
      </button>
      <p style={{ margin: 0, fontSize: 11, opacity: 0.5 }}>
        Edit panel.jsx and this reloads. The count survives.
      </p>
    </div>
  )
}
`

/** What an agent-created panel shows until its builder writes the real thing. */
export const BUILDING_PLACEHOLDER = `export default function Panel() {
  return (
    <div style={{
      display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center',
      opacity: 0.55, fontSize: 12,
    }}>
      Building\u2026
    </div>
  )
}
`

export function panelDirectory(project: string, id: string): string {
  return join(workspacePaths.panels(project), id)
}

function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return PANEL_ID_PATTERN.test(slug) ? slug : `panel-${Date.now().toString(36)}`
}

export async function createPanel(
  project: string,
  title: string,
  source: string = STARTER,
): Promise<PanelDescriptor> {
  // Actions belong to the code that implements them. The starter declares its
  // own; a panel the builder is about to write starts with none, or the header
  // shows controls that call handlers nobody registered.
  const actions =
    source === STARTER
      ? [
          { name: 'reset', title: 'Reset', control: { as: 'button' } },
          {
            name: 'set_step',
            title: 'Step',
            control: { as: 'select', arg: 'size', options: ['1', '5', '10'] },
          },
        ]
      : []
  // The starter knows what it is. A panel the builder is about to write does
  // not yet, so it opens as the neutral placeholder and gains its real icon when
  // the build declares one — you watch it resolve in the dock.
  const icon = source === STARTER ? 'gauge' : DEFAULT_PANEL_ICON
  let id = slugify(title)
  let directory = join(workspacePaths.panels(project), id)

  // Never silently reuse someone else's panel directory.
  for (let n = 2; await exists(directory); n += 1) {
    id = `${slugify(title)}-${String(n)}`
    directory = join(workspacePaths.panels(project), id)
  }

  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'panel.jsx'), source, 'utf8')
  await writeFile(
    join(directory, 'manifest.json'),
    `${JSON.stringify(
      {
        id,
        title,
        icon,
        contract: 1,
        entry: 'panel.jsx',
        // Written from M1 even while nothing forks yet: lineage is the one thing
        // that cannot be reconstructed later (DESIGN §13).
        origin: null,
        actions,
        dependencies: [],
        // Written empty rather than omitted, so the field a panel would widen is
        // visible from the first version — the reach is something you read, not
        // something you have to know to look for (DESIGN §4).
        permissions: { net: [], embed: [], browse: false },
        layout: { minW: 220, minH: 132, prefW: 418, prefH: 286 },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )

  return { id, title }
}

async function exists(target: string): Promise<boolean> {
  try {
    await readFile(join(target, 'panel.jsx'), 'utf8')
    return true
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ state -- */

async function readState(id: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(panelDir(id), 'state.json'), 'utf8'))
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

async function writeState(id: string, patch: Record<string, unknown>): Promise<void> {
  const merged = { ...(await readState(id)), ...patch }
  await writeFile(join(panelDir(id), 'state.json'), `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
}

/* ------------------------------------------------------------------- ipc -- */

let watcher: FSWatcher | null = null

/**
 * A file watcher, not an agent hook: an edit by hand and an edit by the builder
 * take the identical path to the screen (DESIGN §12).
 */
function watchPanels(project: string, notify: (id: string) => void): void {
  watcher?.close()
  try {
    watcher = watch(workspacePaths.panels(project), { recursive: true }, (_event, filename) => {
      if (filename === null) return
      const id = filename.split(/[/\\]/)[0]
      const relevant = filename.endsWith('.jsx') || filename.endsWith('manifest.json')
      if (id !== undefined && PANEL_ID_PATTERN.test(id) && relevant) notify(id)
    })
  } catch {
    watcher = null
  }
}

/**
 * The consent dialog (DESIGN §4).
 *
 * Native rather than drawn in the renderer, for one reason: this is the window
 * where the user decides what generated code may reach, and it should not be
 * something any content in the app could be mistaken for. It also blocks the
 * window, which is correct — the call is waiting on the answer.
 */
function askToReach(getWindow: () => BrowserWindow | null) {
  return async (panelId: string, host: string): Promise<ConsentDecision> => {
    const window = getWindow()
    const options = {
      type: 'question' as const,
      buttons: ['Allow always', 'Allow for now', "Don't allow"],
      defaultId: 1,
      // Escape and the window close button both land here. The safe answer has
      // to be the one you get by not deciding.
      cancelId: 2,
      title: 'Panel wants network access',
      message: `The "${panelId}" panel wants to reach ${host}`,
      detail:
        `This panel did not declare ${host} in its manifest.\n\n` +
        `Allow always writes it into the panel's manifest.json, where you can read or remove it later. ` +
        `Allow for now permits it until Layers quits. The panel never sees your cookies either way — ` +
        `the request is made by Layers, not by the panel.`,
      noLink: true,
    }
    const { response } =
      window === null
        ? await dialog.showMessageBox(options)
        : await dialog.showMessageBox(window, options)
    return response === 0 ? 'always' : response === 1 ? 'session' : 'deny'
  }
}

/**
 * Shared with `agent.ts`, which starts the calls this settles. One registry, so
 * an invocation and its reply cannot end up in two different maps.
 */
export const panelCalls = createPendingCalls()

export function registerPanelIpc(getWindow: () => BrowserWindow | null): void {
  const consent = createConsent({
    ask: askToReach(getWindow),
    grant: (panelId, host) => grantHost(panelDir(panelId), panelId, 'net', host),
  })

  ipcMain.handle(PANEL_CHANNELS.setProject, (_event, project: unknown) => {
    if (typeof project !== 'string') throw new Error('project must be a string')
    activeProject = project
    // Session answers belong to the workspace they were given in. Not cleared on
    // every panel edit, deliberately: re-asking after each save during a build
    // would train the user to click through the dialog, which is the one habit
    // a consent prompt must not create.
    consent.forget()
    watchPanels(project, (id) => {
      // Noticed before the renderer is told, so the reload this triggers already
      // carries the line: otherwise a hand edit made while the panel's Edit view
      // is open shows up one change late, which reads as the app missing it.
      // The check is a read and a hash — the builder's own writes fingerprint
      // themselves first, so they cost that and report nothing.
      void noteForeignEdit(panelDirectory(project, id)).finally(() => {
        getWindow()?.webContents.send(PANEL_CHANNELS.changed, id)
      })
    })
  })

  ipcMain.handle(PANEL_CHANNELS.create, async (_event, project: unknown, title: unknown) => {
    if (typeof project !== 'string' || typeof title !== 'string') throw new Error('bad arguments')
    return createPanel(project, title)
  })

  ipcMain.handle(PANEL_CHANNELS.manifest, async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    return readManifest(panelDir(id), id)
  })

  /**
   * Every panel the project has, for the dock (DESIGN §7).
   *
   * A fresh scan per call rather than a cached index, matching `listPanels`: the
   * directory is the truth, and a panel the agent created a moment ago must show
   * up without anything having remembered to invalidate a cache.
   *
   * Projected down to what the dock draws — the full summaries carry each
   * panel's persisted state, which has no business crossing the bridge to
   * render an icon.
   */
  ipcMain.handle(PANEL_CHANNELS.list, async (_event, project: unknown) => {
    if (typeof project !== 'string') throw new Error('project must be a string')
    const panels = await listPanels(workspacePaths.panels(project))
    return panels.map(
      ({ id, title, icon, built }): PanelCatalogEntry => ({ id, title, icon, built }),
    )
  })

  ipcMain.handle(PANEL_CHANNELS.accept, async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    const directory = panelDir(id)
    await acceptVersion(directory)
    // The mount line carries the version, which is what makes every entry below
    // it attributable to a particular generation of the code. Stamping each line
    // instead would cost a readdir per log call and say less: this way a remount
    // is visible too, and a remount is often the thing that explains the rest.
    const good = await lastGood(directory)
    await appendPanelLog(
      directory,
      entry('mount', `mounted ${good === null ? '(unversioned)' : good.name.replace(/\.jsx$/, '')}`),
    )
  })

  ipcMain.handle(PANEL_CHANNELS.log, async (_event, id: unknown, level: unknown, text: unknown) => {
    if (typeof id !== 'string' || typeof text !== 'string') {
      throw new Error('id and text must be strings')
    }
    const kind = level === 'error' || level === 'warn' ? level : 'note'
    await appendPanelLog(panelDir(id), entry(kind, text))
  })

  ipcMain.handle(PANEL_CHANNELS.rollback, async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    const directory = panelDir(id)

    /**
     * An authored act, and one with the same failure mode as a hand edit
     * (DESIGN §21): the source becomes a *past* generation, and a builder
     * resuming without being told would revise the version it remembers and
     * re-diverge from it.
     *
     * Fingerprinted *before* the restore, not after. The rollback writes the
     * file, which wakes the watcher, which asks whether the file changed under
     * the builder — and between a restore and a fingerprint written after it,
     * the honest answer is yes. That would record the act twice, once as
     * "changed outside the builder" and once as itself, which is precisely the
     * drift §21 is trying to remove. Restoring `lastGood` is what a rollback
     * *is*, so what it will write is known in advance.
     */
    const good = await lastGood(directory)
    if (good !== null) await recordAuthored(directory, good.source)

    const rolled = await rollbackVersion(directory)
    if (rolled) await appendEvent(directory, 'Rolled back to the last accepted version.')
    return rolled
  })

  ipcMain.handle(PANEL_CHANNELS.getState, async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    return readState(id)
  })

  ipcMain.handle(PANEL_CHANNELS.readFile, async (_event, path: unknown) => {
    if (typeof path !== 'string') throw new Error('path must be a string')
    if (activeProject === null) throw new Error('no project open')
    return readProjectFile(activeProject, path)
  })

  ipcMain.handle(PANEL_CHANNELS.readBytes, async (_event, path: unknown) => {
    if (typeof path !== 'string') throw new Error('path must be a string')
    if (activeProject === null) throw new Error('no project open')
    return readProjectBytes(activeProject, path)
  })

  /**
   * A panel's only way out of its frame (DESIGN §4).
   *
   * The frame cannot navigate itself and cannot open a window, so a link inside
   * a panel arrives here as a request the host grants or refuses. Refusal is an
   * error rather than a silent no-op: a panel that asked for something it may
   * not have should say so, which is the failure mode `target="_blank"` had.
   */
  ipcMain.handle(PANEL_CHANNELS.openExternal, async (_event, url: unknown) => {
    const target = externalUrl(url)
    if (target === null) {
      throw new Error(`refused to open ${JSON.stringify(url)}: only http and https links open`)
    }
    await shell.openExternal(target)
  })

  /**
   * One brokered HTTP call, made by the host on a panel's behalf (DESIGN §4).
   *
   * The grant is re-read from the panel's own `manifest.json` on every call
   * rather than trusted from the caller: the renderer says *which panel* is
   * asking — it has just verified the message came from that frame's window —
   * and main decides what that panel may reach. A renderer that got the id wrong
   * can only ever narrow a panel's reach to someone else's, never widen it.
   *
   * Logged unconditionally. Outbound network is the one capability where "what
   * did it just do?" has to be answerable without instrumenting anything, and a
   * line per call is the cheapest honest version of that.
   */
  ipcMain.handle(PANEL_CHANNELS.request, async (_event, id: unknown, request: unknown) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    const { permissions } = await readManifest(panelDir(id), id)

    // An undeclared host is the one refusal a person can answer, so ask before
    // refusing it. Everything else — a bad scheme, credentials in the URL — is
    // not a missing grant and is never put to the user (`reason`, panelReach).
    // Note the grant is widened for *this call only*: a redirect inside
    // brokeredRequest is still checked against what was actually approved.
    let allowed = permissions.net
    const attempt = brokeredUrl(allowed, (request as { url?: unknown } | null)?.url)
    if (attempt.reason === 'host' && attempt.host !== null) {
      if (await consent.consider(id, attempt.host)) allowed = [...allowed, attempt.host]
    }

    const response = await brokeredRequest(allowed, request, net.fetch)
    const target = typeof request === 'object' && request !== null ? (request as { url?: unknown }).url : undefined
    console.log(
      `[layers:net ${id}] ${String(target)} → ${response.error ?? `${String(response.status)}`}`,
    )
    return response
  })

  /** A panel answering a call the agent is waiting on. */
  ipcMain.handle(
    PANEL_CHANNELS.actionResult,
    (_event, call: unknown, value: unknown, error: unknown) => {
      if (typeof call !== 'string') throw new Error('call must be a string')
      panelCalls.settle(
        call,
        typeof value === 'string' ? value : null,
        typeof error === 'string' ? error : null,
      )
    },
  )

  ipcMain.handle(PANEL_CHANNELS.setState, async (_event, id: unknown, patch: unknown) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    if (typeof patch !== 'object' || patch === null) throw new Error('patch must be an object')
    await writeState(id, patch as Record<string, unknown>)
  })
}
