import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { PanelAction } from '../shared/panel.ts'
import { parseManifest } from './panelManifest.ts'

/**
 * The panel library — a client, not a store (DESIGN §8).
 *
 * The library is a **shared, curated server**. Projects hold instances; the
 * library holds templates. A 3D viewer is built well once and adapted
 * thereafter, and "built well once" means once across everyone, not once per
 * machine — which is why this is a client and why there is no local git repo
 * here. Curation is the server's job: templates arrive by submission and are
 * accepted by someone, not written by whoever ran the build.
 *
 * Three consequences shape everything below.
 *
 * **A build must never block on the network.** Panel generation is already slow
 * and a library outage is not a reason to fail. Every read falls back to cache,
 * every failure degrades to "no templates" rather than an error, and a builder
 * that finds nothing simply writes from scratch — which is exactly what it did
 * before the library existed.
 *
 * **Templates are immutable at a version.** A fork records the version it took,
 * and the cache is keyed by it. Re-reading a forked version can never return
 * something different, so "the template improved — do you want those changes?"
 * stays answerable by comparison rather than by hope.
 *
 * **Nothing here parses a version.** It is the server's identifier — a sha, a
 * semver, a snowflake — and it travels as an opaque string.
 */

/** Where cached templates live. Content, not configuration: safe to delete. */
const CACHE = join(homedir(), '.layers', 'library-cache')

/**
 * Long enough that a burst of panel builds costs one request; short enough that
 * a newly curated template shows up the same session.
 */
const CATALOG_TTL_MS = 10 * 60 * 1000

/** A build waits on this at most, twice, before giving up and writing its own. */
const REQUEST_TIMEOUT_MS = 8000

export interface TemplateSummary {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly keywords: readonly string[]
  /** npm packages the template imports, so the cost is visible before forking. */
  readonly dependencies: readonly string[]
  /** Opaque server identifier for this exact content. Never parsed. */
  readonly version: string
}

export interface Template extends TemplateSummary {
  /** The panel.jsx to adapt. */
  readonly code: string
  readonly actions: readonly PanelAction[]
  /** What it is, when to reach for it, what it needs. */
  readonly readme: string
}

/** Recorded in a forked panel's manifest, so lineage survives adaptation. */
export interface TemplateOrigin {
  readonly template: string
  readonly version: string
  readonly forkedAt: string
}

/* ------------------------------------------------------------- transport -- */

function baseUrl(): string | null {
  const configured = process.env['LAYERS_LIBRARY_URL']
  return configured === undefined || configured === '' ? null : configured.replace(/\/$/, '')
}

/** True when a library is configured at all. Absent is normal, not an error. */
export function libraryConfigured(): boolean {
  return baseUrl() !== null
}

async function get(path: string): Promise<unknown | null> {
  const base = baseUrl()
  if (base === null) return null
  try {
    const response = await fetch(`${base}${path}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    // Offline, slow, or unreachable. The caller falls back to cache.
    return null
  }
}

/* ----------------------------------------------------------------- cache -- */

function safe(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '_')
}

async function readCache<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(join(CACHE, file), 'utf8')) as T
  } catch {
    return null
  }
}

async function writeCache(file: string, value: unknown): Promise<void> {
  try {
    await mkdir(CACHE, { recursive: true })
    await writeFile(join(CACHE, file), JSON.stringify(value), 'utf8')
  } catch {
    /* A cache that cannot be written costs a request, not a build. */
  }
}

/* ---------------------------------------------------------------- shapes -- */

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function asSummary(value: unknown): TemplateSummary | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>
  const name = raw['name']
  const version = raw['version']
  // Without both, a template cannot be fetched or a fork attributed.
  if (typeof name !== 'string' || name === '') return null
  if (typeof version !== 'string' || version === '') return null
  return {
    name,
    version,
    title: typeof raw['title'] === 'string' ? raw['title'] : name,
    description: typeof raw['description'] === 'string' ? raw['description'] : '',
    keywords: asStrings(raw['keywords']),
    dependencies: asStrings(raw['dependencies']),
  }
}

function asTemplate(value: unknown): Template | null {
  const summary = asSummary(value)
  if (summary === null) return null
  const raw = value as Record<string, unknown>
  const code = raw['code']
  // A template with no source is not a template; forking it would produce an
  // empty panel that looks like a successful fork.
  if (typeof code !== 'string' || code.trim() === '') return null
  return {
    ...summary,
    code,
    readme: typeof raw['readme'] === 'string' ? raw['readme'] : '',
    // Reused rather than reimplemented, so a template's actions are validated by
    // exactly the rules the shell will render them by.
    actions: parseManifest(summary.name, JSON.stringify({ actions: raw['actions'] ?? [] })).actions,
  }
}

/* ----------------------------------------------------------------- reads -- */

interface CachedCatalog {
  readonly at: number
  readonly templates: readonly TemplateSummary[]
}

/**
 * What the library offers, filtered server-side where possible.
 *
 * Returns [] rather than throwing when there is no library, no network, or no
 * match — all three mean the same thing to a builder: write it yourself.
 */
export async function searchTemplates(query: string): Promise<readonly TemplateSummary[]> {
  const trimmed = query.trim()
  const cacheFile = `catalog-${safe(trimmed) || 'all'}.json`

  const cached = await readCache<CachedCatalog>(cacheFile)
  if (cached !== null && Date.now() - cached.at < CATALOG_TTL_MS) return cached.templates

  const path = trimmed === '' ? '/v1/templates' : `/v1/templates?q=${encodeURIComponent(trimmed)}`
  const body = await get(path)
  if (body === null) {
    // Stale is far better than nothing: the alternative is rebuilding a viewer
    // that already exists because the network blipped.
    return cached?.templates ?? []
  }

  const list = (body as { templates?: unknown }).templates
  const templates = Array.isArray(list)
    ? list.map(asSummary).filter((item): item is TemplateSummary => item !== null)
    : []

  await writeCache(cacheFile, { at: Date.now(), templates } satisfies CachedCatalog)
  return templates
}

/**
 * One template, whole.
 *
 * Cached by name *and* version, because a version is immutable: a hit is
 * guaranteed to be the same bytes the server would return, so it can be served
 * without asking. That is what makes an offline fork of a previously seen
 * template safe rather than merely likely.
 */
export async function fetchTemplate(name: string, version?: string): Promise<Template | null> {
  if (version !== undefined) {
    const hit = await readCache<Template>(`t-${safe(name)}@${safe(version)}.json`)
    if (hit !== null) return hit
  }

  const body = await get(
    `/v1/templates/${encodeURIComponent(name)}${
      version === undefined ? '' : `?version=${encodeURIComponent(version)}`
    }`,
  )
  const template = body === null ? null : asTemplate(body)
  if (template === null) {
    // Any cached version of it beats nothing to adapt.
    return findAnyCached(name)
  }

  await writeCache(`t-${safe(template.name)}@${safe(template.version)}.json`, template)
  return template
}

async function findAnyCached(name: string): Promise<Template | null> {
  try {
    const prefix = `t-${safe(name)}@`
    const files = (await readdir(CACHE)).filter((file) => file.startsWith(prefix))
    // Newest by write order is not knowable here; any pinned version is a valid
    // base to adapt, so the first is as good as the last.
    const file = files[0]
    return file === undefined ? null : await readCache<Template>(file)
  } catch {
    return null
  }
}

/* ------------------------------------------------------------ submission -- */

export interface Submission {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly keywords: readonly string[]
  readonly dependencies: readonly string[]
  /** Normalised before sending — see below. */
  readonly actions: readonly unknown[]
  readonly code: string
  readonly readme: string
}

/**
 * Offer a template to the library.
 *
 * A *submission*, not a write: the library is curated, so this proposes and the
 * server decides. Nothing here should imply the template is now available —
 * saying "added to the library" when it is queued for review would be a lie the
 * next `search_library` exposes.
 */
export async function submitTemplate(
  submission: Submission,
): Promise<{ ok: true; status: string } | { ok: false; error: string }> {
  const base = baseUrl()
  if (base === null) return { ok: false, error: 'No library is configured.' }
  // Normalised on the way out by the same reader that validates on the way in,
  // so a template cannot be submitted declaring a control the shell would refuse
  // to render for whoever forks it.
  const body = {
    ...submission,
    actions: parseManifest(submission.name, JSON.stringify({ actions: submission.actions })).actions,
  }
  try {
    const response = await fetch(`${base}/v1/templates`, {
      method: 'POST',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) {
      return { ok: false, error: `The library refused it (${String(response.status)}).` }
    }
    const reply: unknown = await response.json()
    const status = (reply as { status?: unknown }).status
    return { ok: true, status: typeof status === 'string' ? status : 'submitted' }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
