import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * A local stand-in for the panel library server (DESIGN §8).
 *
 * The real library is shared and curated. This one is neither — it serves
 * `library/templates/` from this repo so the fork path can be exercised without
 * a network, and so a template can be written by hand and immediately forked.
 *
 * It is deliberately faithful about two things the client depends on:
 *
 * - **The catalog is derived by scanning**, never from an index file. An index
 *   drifts from what is actually on disk; a scan cannot.
 * - **A version identifies content.** It is the hash of the template's files, so
 *   editing a template changes its version and the client's version-keyed cache
 *   invalidates itself. A monotonic counter would let the same version mean two
 *   different things, which is the one thing the cache may not survive.
 *
 * And faithful about curation: a submission is *held*, not published. It lands
 * in `library/submissions/` and does not appear in search — because that is what
 * the client promises the user, and a dev server that published immediately
 * would make that promise untestable.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', 'library')
const TEMPLATES = join(ROOT, 'templates')
const SUBMISSIONS = join(ROOT, 'submissions')

export interface Template {
  name: string
  title: string
  description: string
  keywords: string[]
  dependencies: string[]
  version: string
  code: string
  readme: string
  actions: unknown[]
}

async function readIfPresent(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return ''
  }
}

function parse(source: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(source)
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * Exported so the accept step reports the same version this serves. Two
 * definitions of "version" would be a real defect, not duplication: the client
 * caches by version, so a curator told `a91c…` while the server serves `77b2…`
 * has been misinformed about what anyone will actually fetch.
 */
export async function readTemplate(name: string): Promise<Template | null> {
  const dir = join(TEMPLATES, name)
  const code = await readIfPresent(join(dir, 'panel.jsx'))
  // No source, no template. Serving one would produce an empty panel that looks
  // like a successful fork.
  if (code.trim() === '') return null

  const meta = parse(await readIfPresent(join(dir, 'template.json')))
  const manifest = parse(await readIfPresent(join(dir, 'manifest.json')))
  const readme = await readIfPresent(join(dir, 'README.md'))

  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

  return {
    name,
    title: typeof meta['title'] === 'string' ? meta['title'] : name,
    description: typeof meta['description'] === 'string' ? meta['description'] : '',
    keywords: strings(meta['keywords']),
    dependencies: strings(manifest['dependencies']),
    actions: Array.isArray(manifest['actions']) ? manifest['actions'] : [],
    readme,
    code,
    // Content-addressed: edit the template and the version moves with it.
    version: createHash('sha256')
      .update(code)
      .update(JSON.stringify(meta))
      .update(JSON.stringify(manifest))
      .update(readme)
      .digest('hex')
      .slice(0, 12),
  }
}

async function catalog(): Promise<Template[]> {
  let names: string[]
  try {
    names = (await readdir(TEMPLATES, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
  const templates = await Promise.all(names.map(readTemplate))
  return templates.filter((template): template is Template => template !== null)
}

/** Matches how someone would actually search: any word, anywhere, any case. */
function matches(template: Template, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = [template.name, template.title, template.description, ...template.keywords]
    .join(' ')
    .toLowerCase()
  return words.some((word) => haystack.includes(word))
}

function summarize(template: Template): Omit<Template, 'code' | 'readme' | 'actions'> {
  const { code: _code, readme: _readme, actions: _actions, ...summary } = template
  return summary
}

export async function startLibraryServer(port = 0): Promise<{ url: string; close: () => void }> {
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://localhost')
      response.setHeader('content-type', 'application/json')

      if (request.method === 'POST' && url.pathname === '/v1/templates') {
        let body = ''
        for await (const chunk of request) body += String(chunk)
        const submission = parse(body)
        const name = typeof submission['name'] === 'string' ? submission['name'] : 'unnamed'
        await mkdir(SUBMISSIONS, { recursive: true })
        const file = `${name.replace(/[^a-z0-9-]+/gi, '-')}-${String(Date.now())}.json`
        await writeFile(join(SUBMISSIONS, file), JSON.stringify(submission, null, 2), 'utf8')
        console.log(`[library] submission held for review: ${file}`)
        // Held, not published: it will not appear in search until someone moves
        // it into templates/. That is the curation step, modelled honestly.
        response.writeHead(202, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ status: 'pending review' }))
        return
      }

      if (request.method === 'GET' && url.pathname === '/v1/templates') {
        const query = url.searchParams.get('q') ?? ''
        const found = (await catalog()).filter((template) => matches(template, query))
        console.log(`[library] search "${query}" → ${String(found.length)}`)
        response.end(JSON.stringify({ templates: found.map(summarize) }))
        return
      }

      const single = /^\/v1\/templates\/([^/]+)$/.exec(url.pathname)
      if (request.method === 'GET' && single !== null) {
        const template = await readTemplate(decodeURIComponent(single[1] ?? ''))
        if (template === null) {
          response.writeHead(404)
          response.end(JSON.stringify({ error: 'not found' }))
          return
        }
        console.log(`[library] fetch ${template.name}@${template.version}`)
        response.end(JSON.stringify(template))
        return
      }

      response.writeHead(404)
      response.end(JSON.stringify({ error: 'not found' }))
    })().catch((error: unknown) => {
      response.writeHead(500)
      response.end(JSON.stringify({ error: String(error) }))
    })
  })

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  const address = server.address()
  const bound = typeof address === 'object' && address !== null ? address.port : port
  return { url: `http://127.0.0.1:${String(bound)}`, close: () => server.close() }
}

// Run directly for a standalone library: `npm run library`. Compared by resolved
// path, not by basename — `dev.mts` imports this, and a looser check would have
// it start a second server on the fixed port inside the launcher.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requested = Number(process.env['PORT'] ?? 8787)
  const { url } = await startLibraryServer(Number.isFinite(requested) ? requested : 8787)
  const templates = await catalog()
  console.log(`[library] serving ${String(templates.length)} template(s) on ${url}`)
}
