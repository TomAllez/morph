/**
 * How far a panel reaches past its frame, and the brokered call that gets it
 * there — rung 2 of the reach ladder (DESIGN §4).
 *
 * The frame has no network and keeps none: `connect-src 'none'` stays exactly as
 * it was. A panel that needs an API asks the host, and the host calls out on its
 * behalf against the allowlist its manifest declares.
 *
 * This is not ceremony chosen over the simpler thing — the simpler thing does
 * not exist. A `fetch` from inside the frame is a cross-origin request from the
 * `layers-panel://` origin, and no API on the public internet answers a
 * preflight with an `Access-Control-Allow-Origin` for a scheme it has never
 * heard of. Loosening the frame's CSP would buy nothing but a different error
 * message. The host is a Node process: it has no origin, so it has no preflight,
 * so the request simply works.
 *
 * Two things follow from doing it here, and both are the point:
 *
 * - **The grant is on disk.** Which hosts a panel may reach is read from its
 *   manifest at call time, so revoking one is an edit, not a restart, and the
 *   panel cannot widen its own reach by asking differently.
 * - **No ambient authority travels.** There is no cookie jar and no credential
 *   store on this path. A panel sends the headers it wrote and nothing else, so
 *   a generated panel cannot spend an authority it was never handed.
 *
 * Free of Electron imports, so both the allowlist and the transport are testable
 * without a window.
 */

import type { PanelHttpRequest, PanelHttpResponse } from '../shared/panel'

/** Generous for an API response, small enough that one cannot exhaust memory. */
export const MAX_PANEL_RESPONSE_BYTES = 8 * 1024 * 1024

/** Long enough for a slow API, short enough that a hung host is not forever. */
const TIMEOUT_MS = 20_000

/** Redirects are followed by hand (see below), so the chain needs a bound. */
const MAX_REDIRECTS = 5

/**
 * Where plain http is still honest. Everywhere else a brokered request is a
 * request the *host* makes, and silently downgrading one to cleartext on the
 * user's network is not the host's call to make.
 */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Headers a panel may not set.
 *
 * `cookie` because this path carries no ambient credentials and a panel forging
 * one would be the exception; the rest because they describe the connection the
 * host is making, not the request the panel is asking for, and letting generated
 * code rewrite them makes the call something other than what it appears to be.
 */
const REFUSED_HEADERS = new Set([
  'cookie',
  'set-cookie',
  'host',
  'origin',
  'referer',
  'connection',
  'content-length',
  'transfer-encoding',
])

/* ------------------------------------------------------------ allowlist -- */

/**
 * One entry in a `net` or `embed` list: a hostname, or `*.` and a hostname.
 *
 * No scheme and no port. A grant names *who* a panel may talk to, and a port is
 * not an identity — `localhost` and `localhost:8787` are the same party, and
 * making an author pin the port turns a dev server moving from 3000 to 3001 into
 * a permission bug.
 */
const HOST_PATTERN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

export function isValidHostPattern(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 253) return false
  const host = value.toLowerCase()
  if (!HOST_PATTERN.test(host)) return false
  // `*.com` is not a grant, it is the absence of one. A wildcard has to leave at
  // least a registrable name behind it for the entry to mean anything.
  if (host.startsWith('*.') && host.split('.').length < 3) return false
  return true
}

/** Whether a concrete host is covered by the declared patterns. */
export function hostAllowed(patterns: readonly string[], host: string): boolean {
  const target = host.toLowerCase()
  return patterns.some((pattern) => {
    const declared = pattern.toLowerCase()
    // `*.example.com` covers sub.example.com but not example.com itself, which
    // is what the wildcard says and what DNS means by it. A panel that wants
    // both declares both — explicit beats nearly-right.
    if (declared.startsWith('*.')) {
      const suffix = declared.slice(1)
      return target.endsWith(suffix) && target.length > suffix.length
    }
    return target === declared
  })
}

function isLoopback(host: string): boolean {
  return LOOPBACK.has(host.toLowerCase())
}

/**
 * Vet a URL against the grant. Returns the parsed URL, or the refusal the panel
 * hears — refusals are messages, not silence, for the same reason `open:external`
 * throws rather than no-opping: a panel that asked for something it may not have
 * should be able to say so on screen.
 */
export type BrokeredUrl =
  | { url: URL; error: null; reason: null; host: string }
  /**
   * `reason` exists so a caller can tell the one refusal worth asking the user
   * about from the ones that are never a question. An undeclared host is a
   * missing grant, which a person can supply; a `file://` URL is not.
   */
  | { url: null; error: string; reason: 'shape' | 'scheme' | 'host'; host: string | null }

export function brokeredUrl(patterns: readonly string[], input: unknown): BrokeredUrl {
  const refuse = (
    reason: 'shape' | 'scheme' | 'host',
    error: string,
    host: string | null = null,
  ): BrokeredUrl => ({ url: null, error, reason, host })

  if (typeof input !== 'string') return refuse('shape', 'Refused: url must be a string.')

  let url: URL
  try {
    url = new URL(input)
  } catch {
    // Relative, or not a URL at all. A panel has no base to be relative to.
    return refuse('shape', `Refused: "${input}" is not an absolute URL.`)
  }

  if (url.username !== '' || url.password !== '') {
    return refuse('shape', 'Refused: credentials in a URL are not sent.')
  }

  const secure = url.protocol === 'https:'
  const localPlaintext = url.protocol === 'http:' && isLoopback(url.hostname)
  if (!secure && !localPlaintext) {
    return refuse(
      'scheme',
      `Refused: ${url.protocol}// is not brokered — https only, or http on localhost.`,
    )
  }

  if (!hostAllowed(patterns, url.hostname)) {
    return refuse(
      'host',
      patterns.length === 0
        ? `Refused: this panel declares no network access, so it cannot reach ${url.hostname}. Add it to "permissions": { "net": [...] } in manifest.json.`
        : `Refused: ${url.hostname} is not in this panel's "permissions": { "net": [${patterns.map((p) => `"${p}"`).join(', ')}] }.`,
      url.hostname,
    )
  }

  return { url, error: null, reason: null, host: url.hostname }
}

/* --------------------------------------------------------------- embeds -- */

/**
 * The declared embed hosts, as `frame-src` sources.
 *
 * Embedding is the one kind of reach that cannot be brokered: the frame loads
 * the page itself, because that is what showing a page means. So it is a
 * separate grant from `net` — being allowed to *read* an API is not being
 * allowed to *run* a third party's script inside the panel.
 */
export function embedSources(patterns: readonly string[]): string[] {
  return patterns.flatMap((pattern) =>
    isLoopback(pattern) ? [`http://${pattern}:*`, `https://${pattern}:*`] : [`https://${pattern}`],
  )
}

/* ------------------------------------------------------------ transport -- */

/** What both Node's `fetch` and Electron's `net.fetch` can be called as. */
export type Transport = (input: string, init?: RequestInit) => Promise<Response>

const failed = (error: string): PanelHttpResponse => ({
  status: null,
  ok: false,
  headers: {},
  body: null,
  error,
})

function requestHeaders(supplied: Readonly<Record<string, string>> | undefined): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(supplied ?? {})) {
    if (typeof value !== 'string') continue
    if (REFUSED_HEADERS.has(name.toLowerCase())) continue
    try {
      headers.set(name, value)
    } catch {
      /* An invalid header name is dropped, not fatal: losing one beats losing the call. */
    }
  }
  return headers
}

/**
 * Read the body with a ceiling.
 *
 * Streamed rather than `response.text()` because a content-length is a claim,
 * not a constraint: a server that sends more than it promised would otherwise
 * decide how much memory the host spends.
 */
async function readCapped(response: Response): Promise<{ text: string | null; error: string | null }> {
  const stream = response.body
  if (stream === null) return { text: '', error: null }

  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue
      total += value.byteLength
      if (total > MAX_PANEL_RESPONSE_BYTES) {
        await reader.cancel()
        return {
          text: null,
          error: `Response too large: over ${String(MAX_PANEL_RESPONSE_BYTES / 1024 / 1024)} MB.`,
        }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const joined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { text: new TextDecoder().decode(joined), error: null }
}

/**
 * Make one brokered call on a panel's behalf.
 *
 * Redirects are followed by hand. `redirect: 'follow'` would let a 302 carry the
 * request to a host the panel never declared, which is the allowlist deciding
 * nothing at all — so every hop is re-vetted against the same grant, and one
 * that leaves it is a refusal rather than a silent hop.
 */
export async function brokeredRequest(
  patterns: readonly string[],
  request: unknown,
  /**
   * Injected so this module stays Electron-free and testable against a real
   * local server. Main passes Electron's `net.fetch`, which goes through
   * Chromium's stack and therefore honours the system proxy and certificate
   * store — the difference between working and not on a corporate network,
   * where Node's own fetch sees no proxy and simply reports the host as
   * unreachable.
   *
   * Typed to the string form rather than `typeof fetch`, because that is the
   * overlap between the two: `net.fetch` does not take a `URL`.
   */
  transport: Transport = fetch,
): Promise<PanelHttpResponse> {
  if (typeof request !== 'object' || request === null) return failed('Refused: bad request.')
  const { url: input, method: rawMethod, headers: rawHeaders, body } = request as PanelHttpRequest

  const method = (rawMethod ?? 'GET').toUpperCase()
  if (!METHODS.has(method)) return failed(`Refused: ${method} is not a brokered method.`)
  if (body !== undefined && typeof body !== 'string') {
    return failed('Refused: body must be a string.')
  }

  let next = brokeredUrl(patterns, input)
  if (next.url === null) return failed(next.error)

  const headers = requestHeaders(rawHeaders)

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response
    try {
      response = await transport(next.url.href, {
        method,
        headers,
        ...(body === undefined || method === 'GET' || method === 'HEAD' ? {} : { body }),
        /**
         * Non-negotiable, and the reason this is spelled out rather than left
         * to a default: Electron's `net.fetch` runs on Chromium's stack, which
         * has the app's session behind it, and it will attach that session's
         * cookies unless told not to. Node's `fetch` has no jar, so this line
         * looks redundant under test and is load-bearing in production.
         *
         * Two things break without it. The isolation claim above stops being
         * true — a panel's call would carry whatever the app happens to be
         * logged into. And APIs that accept both session and header auth pick
         * the cookie: Atlassian answers a cookie-bearing REST call with
         * "XSRF check failed" and never looks at the Authorization header.
         */
        credentials: 'omit',
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return failed(`Could not reach ${next.url.hostname}: ${reason}`)
    }

    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location !== null) {
      const target = new URL(location, next.url)
      next = brokeredUrl(patterns, target.href)
      if (next.url === null) {
        return failed(`Refused: redirected to ${target.hostname}, which this panel may not reach.`)
      }
      continue
    }

    const plain: Record<string, string> = {}
    for (const [name, value] of response.headers) plain[name.toLowerCase()] = value

    const { text, error } = await readCapped(response)
    if (error !== null) return failed(error)

    return {
      status: response.status,
      ok: response.ok,
      headers: plain,
      body: text,
      // A 4xx is an answer, not a transport failure: the panel gets the status
      // and the body and decides what it means.
      error: null,
    }
  }

  return failed(`Too many redirects (over ${String(MAX_REDIRECTS)}).`)
}
