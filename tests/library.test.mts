import { createServer, type Server } from 'node:http'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

// The cache is real and shared with the app; a test that left entries behind
// would silently pass on the next run for the wrong reason.
const CACHE = join(homedir(), '.layers', 'library-cache')
await rm(CACHE, { recursive: true, force: true })

const TEMPLATE = {
  name: 'mesh-viewer',
  title: 'Mesh viewer',
  description: 'Orbit-controlled 3D viewer for STL and OBJ meshes.',
  keywords: ['3d', 'mesh', 'stl'],
  dependencies: ['three'],
  version: 'v7',
  code: "export default function Panel() { return <div /> }\n",
  readme: 'Reach for this when a project has meshes to look at.',
  actions: [{ name: 'reset_view', title: 'Reset view' }],
}

let requests = 0
let offline = false
const submissions: unknown[] = []

const server: Server = createServer((request, response) => {
  requests += 1
  if (offline) {
    request.destroy()
    return
  }
  const url = new URL(request.url ?? '/', 'http://localhost')

  if (request.method === 'POST' && url.pathname === '/v1/templates') {
    let body = ''
    request.on('data', (chunk) => (body += String(chunk)))
    request.on('end', () => {
      submissions.push(JSON.parse(body))
      response.writeHead(202, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ status: 'pending review' }))
    })
    return
  }

  response.setHeader('content-type', 'application/json')
  if (url.pathname === '/v1/templates') {
    const query = url.searchParams.get('q') ?? ''
    const matches = query === '' || TEMPLATE.keywords.some((word) => query.includes(word))
    response.end(JSON.stringify({ templates: matches ? [TEMPLATE] : [] }))
    return
  }
  if (url.pathname === '/v1/templates/mesh-viewer') {
    response.end(JSON.stringify(TEMPLATE))
    return
  }
  response.writeHead(404)
  response.end('{}')
})

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = (server.address() as { port: number }).port
process.env['LAYERS_LIBRARY_URL'] = `http://127.0.0.1:${String(port)}`

// Imported after the env is set, so the module reads a configured library.
const { searchTemplates, fetchTemplate, submitTemplate, libraryConfigured } = await import(
  '../src/main/library.ts'
)

check('a configured library is detected', libraryConfigured(), true)

const found = await searchTemplates('3d')
check('a match comes back', found.map((t) => t.name), ['mesh-viewer'])
check('with the cost of forking visible up front', found[0]?.dependencies, ['three'])

check('no match is empty, not an error', (await searchTemplates('spreadsheet')).length, 0)

const template = await fetchTemplate('mesh-viewer')
check('a template carries its code', template?.code.includes('export default'), true)
check('and its README, which the builder is told to read', template?.readme.length !== 0, true)
// Normalised by the same reader the shell renders with, so a template cannot
// declare a control that the panel chrome would then refuse to draw.
check('actions arrive normalised', template?.actions, [
  { name: 'reset_view', title: 'Reset view', control: { as: 'button' } },
])
check('a missing template is null, not a throw', await fetchTemplate('nope'), null)

/* ------------------------------------------------------------- offline ---- */

// The point of the cache: a build must never fail because the library is down.
offline = true

const before = requests
check('a cached version is served without asking', (await fetchTemplate('mesh-viewer', 'v7'))?.version, 'v7')
check('and it really did not ask', requests, before)

check(
  'an unversioned fetch falls back to any cached copy',
  (await fetchTemplate('mesh-viewer'))?.name,
  'mesh-viewer',
)
check(
  'search falls back to the cached catalog rather than nothing',
  (await searchTemplates('3d')).map((t) => t.name),
  ['mesh-viewer'],
)
check('a never-seen template is simply absent', await fetchTemplate('grid'), null)

offline = false

/* ---------------------------------------------------------- submission ---- */

const submitted = await submitTemplate({
  name: 'mesh-viewer',
  title: 'Mesh viewer',
  description: 'x',
  keywords: [],
  dependencies: ['three'],
  actions: [],
  code: 'export default function Panel() { return null }',
  readme: 'y',
})
// Curated: the server decides. "Submitted" must never read as "available".
check('submitting reports the server’s status verbatim', submitted, {
  ok: true,
  status: 'pending review',
})
check('and the template actually reached the server', submissions.length, 1)

/* ----------------------------------------------------- no library at all -- */

delete process.env['LAYERS_LIBRARY_URL']
await rm(CACHE, { recursive: true, force: true })
check('an unconfigured library reports itself', libraryConfigured(), false)
check('search is empty rather than broken', (await searchTemplates('3d')).length, 0)
check('fetch is null rather than broken', await fetchTemplate('mesh-viewer'), null)
check(
  'submitting says so plainly',
  await submitTemplate({
    name: 'x',
    title: 'x',
    description: '',
    keywords: [],
    dependencies: [],
    actions: [],
    code: 'x',
    readme: '',
  }),
  { ok: false, error: 'No library is configured.' },
)

server.close()
await rm(CACHE, { recursive: true, force: true })

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
