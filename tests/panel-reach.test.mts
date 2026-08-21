import { createServer } from 'node:http'
import {
  brokeredRequest,
  brokeredUrl,
  embedSources,
  hostAllowed,
  isValidHostPattern,
} from '../src/main/panelReach.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}` + (ok ? '' : `  got ${JSON.stringify(actual)}`))
}

/* ------------------------------------------------------------ patterns -- */

check('a hostname is a pattern', isValidHostPattern('api.example.com'), true)
check('a subdomain wildcard is a pattern', isValidHostPattern('*.example.com'), true)
check('localhost is a pattern', isValidHostPattern('localhost'), true)

// Each of these is a grant that would mean more than it looks like it means.
check('a bare wildcard is not a pattern', isValidHostPattern('*'), false)
check('a whole TLD is not a pattern', isValidHostPattern('*.com'), false)
check('a scheme is not a pattern', isValidHostPattern('https://api.example.com'), false)
check('a port is not a pattern', isValidHostPattern('localhost:8787'), false)
check('a path is not a pattern', isValidHostPattern('example.com/api'), false)
check('an interior wildcard is not a pattern', isValidHostPattern('api.*.com'), false)
check('a non-string is not a pattern', isValidHostPattern(42), false)

check('an exact host matches', hostAllowed(['api.example.com'], 'api.example.com'), true)
check('matching ignores case', hostAllowed(['api.example.com'], 'API.Example.COM'), true)
check('a wildcard matches a subdomain', hostAllowed(['*.example.com'], 'api.example.com'), true)
check('a wildcard matches deeper', hostAllowed(['*.example.com'], 'a.b.example.com'), true)

// The near-misses. Each of these is a host someone could reasonably expect to
// match, and each would be a different party than the one that was declared.
check('a wildcard does not match the apex', hostAllowed(['*.example.com'], 'example.com'), false)
check('a suffix is not a match', hostAllowed(['example.com'], 'notexample.com'), false)
check('a wildcard suffix is not a match', hostAllowed(['*.example.com'], 'evilexample.com'), false)
check('a longer host is not a match', hostAllowed(['example.com'], 'example.com.evil.net'), false)
check('an empty grant matches nothing', hostAllowed([], 'example.com'), false)

/* ----------------------------------------------------------------- urls -- */

const allowed = ['api.example.com', 'localhost']
const refused = (url: string): boolean => brokeredUrl(allowed, url).url === null

check('a declared https url passes', refused('https://api.example.com/v1/x'), false)
check('an undeclared host is refused', refused('https://evil.example.net/'), true)
check('plaintext http is refused', refused('http://api.example.com/'), true)
// The exception, and the only one: a dev server on this machine is not a
// downgrade anyone can intercept.
check('http on localhost passes', refused('http://localhost:8787/v1/x'), false)
check('a non-http scheme is refused', refused('file:///etc/passwd'), true)
check('a relative url is refused', refused('/v1/x'), true)
check('credentials in a url are refused', refused('https://u:p@api.example.com/'), true)

// A panel with no grant should be told what to do about it, not just told no.
const noGrant = brokeredUrl([], 'https://api.example.com/')
check(
  'refusal with no grant names the manifest field',
  noGrant.error?.includes('"permissions"'),
  true,
)

/* --------------------------------------------------------------- embeds -- */

check('an embed host becomes an https source', embedSources(['example.com']), ['https://example.com'])
check('an embed wildcard survives', embedSources(['*.example.com']), ['https://*.example.com'])
check('localhost embeds allow either scheme', embedSources(['localhost']), [
  'http://localhost:*',
  'https://localhost:*',
])

/* ------------------------------------------------------------ transport -- */

// A real server, because the parts worth testing here — that a redirect off the
// allowlist is refused, that an oversized body is cut off — are properties of
// the transport, not of the URL parser.
let hits = 0
const server = createServer((request, response) => {
  hits += 1
  const path = request.url ?? '/'
  if (path === '/json') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true }))
    return
  }
  if (path === '/missing') {
    response.writeHead(404, { 'content-type': 'text/plain' })
    response.end('nope')
    return
  }
  if (path === '/echo') {
    let body = ''
    request.on('data', (chunk) => (body += String(chunk)))
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ method: request.method, body, sent: request.headers['x-sent'] ?? null, cookie: request.headers['cookie'] ?? null }))
    })
    return
  }
  if (path === '/offsite') {
    // The move the allowlist exists to stop: a 302 carrying the call somewhere
    // the panel never declared.
    response.writeHead(302, { location: 'https://evil.example.net/steal' })
    response.end()
    return
  }
  if (path === '/local-redirect') {
    response.writeHead(302, { location: '/json' })
    response.end()
    return
  }
  if (path === '/huge') {
    response.writeHead(200, { 'content-type': 'text/plain' })
    // Comfortably past the 8 MB ceiling, streamed so the cap has to do the work.
    for (let i = 0; i < 20; i += 1) response.write('x'.repeat(1024 * 1024))
    response.end()
    return
  }
  response.writeHead(404)
  response.end()
})

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const port = typeof address === 'object' && address !== null ? address.port : 0
const base = `http://localhost:${String(port)}`
const grant = ['localhost']

const json = await brokeredRequest(grant, { url: `${base}/json` })
check('a brokered GET returns the body', json.body, '{"ok":true}')
check('a brokered GET reports ok', json.ok, true)
check('a brokered GET carries headers', json.headers['content-type'], 'application/json')

// A 404 is an answer. Reporting it as a transport error would leave a panel
// unable to tell "the API said no" from "the API was unreachable".
const missing = await brokeredRequest(grant, { url: `${base}/missing` })
check('a 404 is not an error', missing.error, null)
check('a 404 reports its status', missing.status, 404)
check('a 404 is not ok', missing.ok, false)

const echo = await brokeredRequest(grant, {
  url: `${base}/echo`,
  method: 'POST',
  body: 'hello',
  headers: { 'x-sent': 'yes', cookie: 'session=secret' },
})
const echoed = JSON.parse(echo.body ?? '{}') as Record<string, unknown>
check('a POST body arrives', echoed['body'], 'hello')
check('the method arrives', echoed['method'], 'POST')
check('a panel header is passed through', echoed['sent'], 'yes')
// No ambient authority, and none forged either.
check('a cookie header is stripped', echoed['cookie'], null)

const undeclared = await brokeredRequest(grant, { url: 'https://api.example.com/' })
check('an undeclared host never leaves', undeclared.error?.startsWith('Refused:'), true)
check('a refusal has no status', undeclared.status, null)

const before = hits
const offsite = await brokeredRequest(grant, { url: `${base}/offsite` })
check('a redirect off the allowlist is refused', offsite.error?.includes('evil.example.net'), true)
check('and the second host is never contacted', hits, before + 1)

const local = await brokeredRequest(grant, { url: `${base}/local-redirect` })
check('a redirect inside the allowlist is followed', local.body, '{"ok":true}')

const huge = await brokeredRequest(grant, { url: `${base}/huge` })
check('an oversized response is cut off', huge.error?.includes('too large'), true)
check('and nothing partial is handed over', huge.body, null)

const badMethod = await brokeredRequest(grant, { url: `${base}/json`, method: 'TRACE' })
check('an unsupported method is refused', badMethod.error?.includes('TRACE'), true)

// Invisible under Node's fetch, which has no cookie jar, and load-bearing under
// Electron's net.fetch, which has the app's whole session behind it. Without
// this the panel's call carries whatever the app is logged into — and an API
// that accepts either cookie or header auth will pick the cookie and ignore the
// Authorization header (this is exactly Atlassian's "XSRF check failed").
let seen: RequestInit | undefined
await brokeredRequest(grant, { url: `${base}/json` }, (input, init) => {
  seen = init
  return fetch(input, init)
})
check('ambient credentials are never attached', seen?.credentials, 'omit')

server.close()

console.log(failures === 0 ? '\nall ok' : `\n${String(failures)} failure(s)`)
process.exit(failures === 0 ? 0 : 1)
