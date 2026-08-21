import { app, ipcMain, protocol, type BrowserWindow } from 'electron'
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
} from '../shared/panel'
import { DEFAULT_PANEL_ICON } from '../shared/panelIcons'
import { listPanels } from './panelCatalog'
import { readManifest } from './panelManifest'
import { readProjectBytes, readProjectFile } from './panelFiles'
import { bundlePackage, ensurePackages, installedPackages, ownerOf } from './packages'
import { PanelSourceError, transformPanelSource } from './panelTransform'
import { acceptVersion, rollbackVersion } from './panelVersions'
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
function panelDocument(dependencies: readonly string[]): { html: string; csp: string } {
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

  const csp = [
    "default-src 'none'",
    `script-src ${PANEL_SCHEME}: ${sha256(importMap)}`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    "connect-src 'none'",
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
        const { html, csp } = panelDocument(manifest.dependencies)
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

export function registerPanelIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(PANEL_CHANNELS.setProject, (_event, project: unknown) => {
    if (typeof project !== 'string') throw new Error('project must be a string')
    activeProject = project
    watchPanels(project, (id) => {
      getWindow()?.webContents.send(PANEL_CHANNELS.changed, id)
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
    await acceptVersion(panelDir(id))
  })

  ipcMain.handle(PANEL_CHANNELS.rollback, async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    return rollbackVersion(panelDir(id))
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

  ipcMain.handle(PANEL_CHANNELS.setState, async (_event, id: unknown, patch: unknown) => {
    if (typeof id !== 'string') throw new Error('id must be a string')
    if (typeof patch !== 'object' || patch === null) throw new Error('patch must be an object')
    await writeState(id, patch as Record<string, unknown>)
  })
}
