import { build, type Plugin } from 'esbuild'
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { isValidPackageName } from './packageName.ts'

/**
 * The shared package store.
 *
 * DESIGN §5 called for a curated stdlib bundled into the host. This replaces it:
 * a panel declares what it needs, and Layers installs it **once, for every
 * panel**. The reasons that beat curation:
 *
 * - The curated list is always wrong. Whatever ships, the next panel wants the
 *   thing that didn't, and widening it is a release rather than a decision.
 * - Cost is paid per package, not per panel. The second panel that wants three
 *   waits for nothing, which is the whole point of a shared store.
 * - The runtime stays small. A workspace that never renders 3D never carries a
 *   3D library.
 *
 * What the stdlib argument got right, and is kept: the surface stays *vetted and
 * offline*. Installs happen once, are pinned to the version first resolved,
 * recorded in a file you can read, and never repeated — so a panel built today
 * and reloaded in a year is bit-identical, with the network out of the loop.
 *
 * It lives beside the library (§8) rather than in the project, for the same
 * reason: it is Layers' asset, not the project's, and sharing it across projects
 * is the point.
 */

const execFileAsync = promisify(execFile)

export const STORE = join(homedir(), '.layers', 'packages')

const BUNDLES = join(STORE, 'bundles')
const MANIFEST = join(STORE, 'package.json')
const LOCK = join(STORE, 'installed.json')

/** A slow network should not look like a hung build forever. */
const INSTALL_TIMEOUT_MS = 180_000

type Lock = Record<string, string>

async function readLock(): Promise<Lock> {
  try {
    const parsed: unknown = JSON.parse(await readFile(LOCK, 'utf8'))
    return typeof parsed === 'object' && parsed !== null ? (parsed as Lock) : {}
  } catch {
    return {}
  }
}

export async function installedPackages(): Promise<Lock> {
  return readLock()
}

async function prepareStore(): Promise<void> {
  await mkdir(BUNDLES, { recursive: true })
  try {
    await readFile(MANIFEST, 'utf8')
  } catch {
    // `private` so nothing here can ever be published by accident.
    await writeFile(
      MANIFEST,
      `${JSON.stringify({ name: 'layers-packages', private: true, version: '1.0.0' }, null, 2)}\n`,
      'utf8',
    )
  }
}

async function installedVersion(name: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(join(STORE, 'node_modules', ...name.split('/'), 'package.json'), 'utf8'),
    )
    const version = (parsed as { version?: unknown }).version
    return typeof version === 'string' ? version : null
  } catch {
    return null
  }
}

export interface EnsureResult {
  /** name → version, for everything now available. */
  readonly resolved: Record<string, string>
  readonly errors: readonly string[]
}

/**
 * Make packages available, installing only what is missing.
 *
 * Already-present packages are not re-resolved, so the first panel to ask for
 * `three` decides the version every later panel gets. That is deliberate: a
 * shared store with drifting versions is worse than either a pinned one or no
 * store at all, because two panels would silently get different code.
 */
export async function ensurePackages(
  names: readonly string[],
  onStep: (message: string) => void,
): Promise<EnsureResult> {
  const resolved: Record<string, string> = {}
  const errors: string[] = []
  if (names.length === 0) return { resolved, errors }

  await prepareStore()
  const lock = await readLock()

  const wanted: string[] = []
  for (const name of names) {
    if (!isValidPackageName(name)) {
      errors.push(`"${name}" is not a valid npm package name.`)
      continue
    }
    const known = lock[name] ?? (await installedVersion(name))
    if (known !== null && known !== undefined) {
      resolved[name] = known
      continue
    }
    wanted.push(name)
  }

  for (const name of wanted) {
    onStep(`installing ${name}`)
    try {
      // execFile, not a shell: the name is an argument, never a command line.
      await execFileAsync(
        'npm',
        ['install', '--prefix', STORE, '--no-audit', '--no-fund', '--save-exact', name],
        { timeout: INSTALL_TIMEOUT_MS, windowsHide: true },
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      errors.push(`Could not install ${name}: ${message.split('\n')[0] ?? message}`)
      continue
    }

    const version = await installedVersion(name)
    if (version === null) {
      errors.push(`Installed ${name} but could not read its version.`)
      continue
    }
    resolved[name] = version
    lock[name] = version
    onStep(`installed ${name}@${version}`)
  }

  if (wanted.length > 0) {
    await writeFile(LOCK, `${JSON.stringify(lock, null, 2)}\n`, 'utf8')
  }
  return { resolved, errors }
}

/* --------------------------------------------------------------- serving -- */

function cacheKey(specifier: string): string {
  return `${specifier.replace(/[^a-zA-Z0-9]+/g, '_')}.js`
}

/**
 * Which installed package a specifier belongs to.
 *
 * Resolved against what is installed rather than by parsing slashes, because
 * `@scope/pkg/sub/path` and `pkg/sub/path` cannot be told apart syntactically.
 * Longest match wins so `@scope/pkg` beats a hypothetical `@scope`.
 */
export function ownerOf(specifier: string, installed: readonly string[]): string | null {
  let best: string | null = null
  for (const name of installed) {
    if (specifier === name || specifier.startsWith(`${name}/`)) {
      if (best === null || name.length > best.length) best = name
    }
  }
  return best
}

/**
 * Bundle a package (or one of its subpaths) into a single browser ESM file.
 *
 * Bundled rather than served raw because npm is not a browser module system:
 * packages ship CommonJS, reach for node built-ins, and import each other by
 * bare specifier. esbuild resolves all of that once, at install time, and what
 * reaches the frame is a plain module — no import map games, no CDN, no network.
 *
 * A subpath is bundled with its own package marked external, so
 * `three/examples/jsm/controls/OrbitControls.js` imports the *same* three the
 * panel does. Inlining it instead would give the subpath a private copy, and
 * every `instanceof` across the boundary would quietly fail.
 */
export async function bundlePackage(specifier: string, owner: string): Promise<string> {
  const cached = join(BUNDLES, cacheKey(specifier))
  try {
    return await readFile(cached, 'utf8')
  } catch {
    /* Not built yet. */
  }

  const result = await build({
    stdin: {
      // `export *` does not carry a default; packages that have one need it too.
      contents: `import * as ns from ${JSON.stringify(specifier)}
export * from ${JSON.stringify(specifier)}
export default ns.default ?? ns
`,
      resolveDir: STORE,
      loader: 'js',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    logLevel: 'silent',
    // Parsed on every panel load, so the cost of minifying once is repaid
    // immediately; nothing here is ever read by a human.
    minify: true,
    plugins: specifier === owner ? [] : [shareOwner(owner)],
  })

  const code = result.outputFiles[0]?.text ?? ''
  // esbuild reports some failures as an empty result rather than a throw, and
  // caching that would serve a silently-broken module forever.
  if (code.trim() === '') throw new Error(`Bundling "${specifier}" produced nothing.`)

  await mkdir(BUNDLES, { recursive: true })
  await writeFile(cached, code, 'utf8')
  return code
}

/**
 * Keep the owning package external for a subpath bundle — *exactly*, by name.
 *
 * `external: ['three']` cannot do this: esbuild treats it as matching the
 * package and everything under it, so it externalises the entry point itself and
 * emits a one-line re-export of the thing it was asked to bundle. Resolving on
 * an anchored pattern instead matches the bare import and nothing else.
 */
function shareOwner(owner: string): Plugin {
  const exact = new RegExp(`^${owner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
  return {
    name: 'layers-share-owner',
    setup(builder) {
      builder.onResolve({ filter: exact }, () => ({ path: owner, external: true }))
    },
  }
}
