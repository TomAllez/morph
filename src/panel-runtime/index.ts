/**
 * The module every panel imports, bundled once and served to each panel frame.
 *
 * One module answers three specifiers — `react`, `react/jsx-runtime`, and
 * `@layers/panel` — because the frame's import map points all three here. That
 * keeps a panel's dependency surface to exactly what the host vetted: there is
 * no npm inside a panel (DESIGN §5).
 */
import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ComponentType,
  type IframeHTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { createRoot } from 'react-dom/client'
import type {
  BrowserState,
  PanelHttpRequest,
  PanelHttpResponse,
  PanelInbound,
  PanelOutbound,
} from '../shared/panel'

export { default } from 'react'
export { jsx, jsxs, jsxDEV } from 'react/jsx-runtime'

// Enumerated rather than `export *`: React is CJS, so a star re-export resolves
// to nothing. Listing them is the better outcome anyway — this *is* the vetted
// surface, and a panel reaching for something absent fails at build time with a
// clear message instead of at runtime with an undefined.
export {
  Children,
  Fragment,
  Profiler,
  StrictMode,
  Suspense,
  cloneElement,
  createContext,
  createElement,
  forwardRef,
  isValidElement,
  lazy,
  memo,
  startTransition,
  use,
  useActionState,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useImperativeHandle,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useOptimistic,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  version,
} from 'react'

type State = Record<string, unknown>

let state: State = {}
let hydrated = false
const subscribers = new Set<() => void>()

function post(message: PanelOutbound): void {
  window.parent.postMessage(message, '*')
}

function notify(): void {
  for (const subscriber of subscribers) subscriber()
}

type FileResult = { text: string | null; error: string | null; loading: boolean }
const files = new Map<string, FileResult>()
const fileWaiters = new Set<() => void>()

type BytesResult = { bytes: Uint8Array | null; error: string | null; loading: boolean }
const blobs = new Map<string, BytesResult>()
const blobWaiters = new Set<() => void>()

type ActionHandler = (args: Record<string, unknown>) => unknown
const actions = new Map<string, ActionHandler>()

/**
 * Declared inputs, as the host has supplied them so far (DESIGN §3).
 *
 * Kept apart from `state` even though both are host-held maps that a hook reads.
 * They differ in who owns the value: panel state is the panel's, written by the
 * panel and merely persisted by the host, while an input is the host's — the
 * panel cannot set one, and a panel that could would be able to lie to itself
 * about which document it is showing.
 */
const inputs = new Map<string, unknown>()
const inputWaiters = new Set<() => void>()

/**
 * What a handler returned, as the transport can carry it.
 *
 * Strings pass through — most answers are already text, and JSON-quoting them
 * would make the agent unwrap something it never wrapped. Everything else is
 * JSON, which is also the check that the value can cross the boundary at all:
 * a React element or a DOM node fails here, with a message, rather than
 * arriving as `DataCloneError` from postMessage.
 */
function encodeResult(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  return JSON.stringify(value) ?? ''
}

/**
 * In-flight brokered calls, by correlation id.
 *
 * Keyed by a counter rather than by URL, unlike the file caches above: two GETs
 * of the same endpoint are two questions with two answers, and collapsing them
 * onto one key would hand the second reply to the first caller.
 */
let nextRequestId = 0
const pending = new Map<number, (response: PanelHttpResponse) => void>()

/** Browser surfaces this panel is driving, by id, so state can be routed back. */
const surfaces = new Map<string, (state: BrowserState) => void>()
let nextSurfaceId = 0

/** Page reads waiting on the shell. */
const reads = new Map<string, (result: { content: string | null; error: string | null }) => void>()
let nextReadId = 0

window.addEventListener('message', (event: MessageEvent<PanelInbound>) => {
  if (event.data.type === 'state') {
    state = event.data.value
    hydrated = true
    notify()
    return
  }

  if (event.data.type === 'input') {
    inputs.set(event.data.name, event.data.value)
    for (const waiter of inputWaiters) waiter()
    return
  }

  if (event.data.type === 'file') {
    files.set(event.data.path, {
      text: event.data.text,
      error: event.data.error,
      loading: false,
    })
    for (const waiter of fileWaiters) waiter()
    return
  }

  if (event.data.type === 'bytes') {
    blobs.set(event.data.path, {
      bytes: event.data.bytes,
      error: event.data.error,
      loading: false,
    })
    for (const waiter of blobWaiters) waiter()
    return
  }

  if (event.data.type === 'net:response') {
    const settle = pending.get(event.data.id)
    pending.delete(event.data.id)
    settle?.(event.data.response)
    return
  }

  if (event.data.type === 'browser:state') {
    surfaces.get(event.data.surface)?.(event.data.state)
    return
  }

  if (event.data.type === 'browser:page') {
    const settle = reads.get(event.data.call)
    reads.delete(event.data.call)
    settle?.({ content: event.data.content, error: event.data.error })
    return
  }

  if (event.data.type === 'action') {
    const { name, args, call } = event.data
    const handler = actions.get(name)
    // A declared action with no handler is a manifest that drifted ahead of the
    // code — worth reporting, not worth crashing over. Reported to the caller
    // too, when there is one, or it waits out the timeout for an answer that
    // was never coming.
    if (handler === undefined) {
      const message = `No handler registered for action "${name}"`
      if (call !== null) post({ type: 'action:result', call, value: null, error: message })
      else post({ type: 'error', message })
      return
    }

    // Async because a handler may be — reading a page, awaiting a request. A
    // synchronous one resolves immediately and costs a microtask.
    void (async () => {
      try {
        const value = await handler(args)
        if (call !== null) post({ type: 'action:result', call, value: encodeResult(value), error: null })
      } catch (error) {
        if (call !== null) post({ type: 'action:result', call, value: null, error: String(error) })
        else post({ type: 'error', message: String(error) })
      }
    })()
  }
})

// A panel that throws must say so rather than sitting there blank; the host
// turns this into a failed state and a rollback (DESIGN §12).
window.addEventListener('error', (event) => {
  post({ type: 'error', message: event.message })
})
window.addEventListener('unhandledrejection', (event) => {
  post({ type: 'error', message: String(event.reason) })
})

/* ------------------------------------------------------------------- log -- */

function render(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return `${value.name}: ${value.message}`
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    // Circular, or a DOM node. Worth a line saying so rather than throwing from
    // inside a logging call, which would turn diagnosis into the bug.
    return String(value)
  }
}

/**
 * Say what this panel decided, into its own log (DESIGN §7).
 *
 * Decisions, not data: that the delimiter sniffed as ";" and 4 columns were
 * found, not the rows themselves. A shape is nearly always enough to locate a
 * bug, and it is far less of someone's spreadsheet to quote into an agent's
 * context.
 */
export function log(...parts: readonly unknown[]): void {
  post({ type: 'log', level: 'note', text: parts.map(render).join(' ') })
}

/**
 * `console.warn` and `console.error` are forwarded too.
 *
 * Not tidiness — it is the difference between a log that fills and one that
 * stays empty. A builder writing a panel reaches for `console.error` by habit,
 * and in a frame whose console nobody can see that call is indistinguishable
 * from having written nothing. `console.log` is deliberately *not* forwarded:
 * it is where chatter goes, and chatter is what evicts the entry that mattered.
 */
for (const level of ['warn', 'error'] as const) {
  const original = console[level].bind(console)
  console[level] = (...parts: readonly unknown[]): void => {
    original(...parts)
    post({ type: 'log', level, text: parts.map(render).join(' ') })
  }
}

/**
 * Panel-local state, persisted by the host to `state.json`.
 *
 * This is also what makes reload cheap: because state lives outside the frame,
 * a remount restores it, so the host never needs to preserve anything itself.
 */
export function usePanelState<T>(
  key: string,
  initial: T,
): [T, (next: T | ((prev: T) => T)) => void] {
  const [, bump] = useState(0)

  useEffect(() => {
    const subscriber = (): void => bump((n) => n + 1)
    subscribers.add(subscriber)
    return () => {
      subscribers.delete(subscriber)
    }
  }, [])

  const value = (hydrated && key in state ? state[key] : initial) as T

  // Kept in step on every render *and* inside `set`, so a run of updaters in one
  // tick chains off each other rather than all seeing the pre-render value.
  const latest = useRef(value)
  latest.current = value

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      /**
       * React's updater form, supported because a panel author will reach for
       * it without thinking — `setTabs(prev => ...)` is how you write this
       * everywhere else. Without this the function itself became the value and
       * postMessage threw `DataCloneError`, which names nothing useful.
       */
      const resolved =
        typeof next === 'function' ? (next as (prev: T) => T)(latest.current) : next

      state = { ...state, [key]: resolved }
      latest.current = resolved
      notify()

      try {
        post({ type: 'state:set', patch: { [key]: resolved } })
      } catch {
        // The local update already happened, so the panel keeps working and
        // only persistence is lost. Said plainly, because the browser's own
        // message for this does not mention the panel, the key, or the rule.
        console.error(
          `[@layers/panel] state "${key}" was not saved: the value cannot cross the ` +
            `frame boundary. Panel state is persisted as JSON, so it must be plain ` +
            `data — no functions, class instances, DOM nodes or Maps/Sets.`,
        )
      }
    },
    [key],
  )

  return [value, set]
}

/**
 * Read an input declared in `manifest.json` (DESIGN §3, §14).
 *
 * Today there is one: `useInput('document')` gives the project-relative path of
 * the document routed to this panel, and re-renders when a different one is
 * routed. Null until one has been.
 *
 * Reactive rather than fixed at mount, which is what lets a second document
 * arrive without discarding the frame — and therefore without discarding the
 * scroll position, the selection, and the parse the panel already did.
 *
 * There is no setter, deliberately. An input is supplied *to* a panel; a panel
 * that could write its own would be able to disagree with the host about which
 * document it is showing, and the log line it wrote about the parse would name
 * the wrong file.
 */
export function useInput<T = string>(name: string): T | null {
  const [, bump] = useState(0)

  useEffect(() => {
    const waiter = (): void => bump((n) => n + 1)
    inputWaiters.add(waiter)
    return () => {
      inputWaiters.delete(waiter)
    }
  }, [])

  return (inputs.get(name) ?? null) as T | null
}

/**
 * Implement an action declared in `manifest.json`. The same handler answers the
 * rendered control and, later, the MCP tool — so the two can never diverge.
 *
 * The handler is kept in a ref-like slot rather than captured, so a re-render
 * with fresh state does not leave the host invoking a stale closure.
 */
export function useAction(name: string, handler: ActionHandler): void {
  const latest = useRef(handler)
  latest.current = handler

  useEffect(() => {
    const dispatch: ActionHandler = (args) => latest.current(args)
    actions.set(name, dispatch)
    return () => {
      if (actions.get(name) === dispatch) actions.delete(name)
    }
  }, [name])
}

/**
 * Read a project file, by path relative to the project root.
 *
 * The frame has no filesystem: the host reads and posts the contents back. Use
 * this instead of pasting data into the panel — the file stays the source of
 * truth, and a 25,000-row CSV costs nothing to generate.
 */
export function usePanelFile(path: string): FileResult {
  const [, bump] = useState(0)

  useEffect(() => {
    const waiter = (): void => bump((n) => n + 1)
    fileWaiters.add(waiter)
    if (!files.has(path)) {
      files.set(path, { text: null, error: null, loading: true })
      post({ type: 'file:get', path })
    }
    return () => {
      fileWaiters.delete(waiter)
    }
  }, [path])

  return files.get(path) ?? { text: null, error: null, loading: true }
}

/**
 * Read a project file as raw bytes.
 *
 * Use this for anything that is not text — meshes, images, archives, any binary
 * format. `usePanelFile` decodes as utf8, which does not fail on binary input:
 * it silently replaces every invalid byte, so the data arrives corrupted rather
 * than absent. Build views on `bytes.buffer` (DataView, Float32Array) to parse.
 */
export function usePanelBytes(path: string): BytesResult {
  const [, bump] = useState(0)

  useEffect(() => {
    const waiter = (): void => bump((n) => n + 1)
    blobWaiters.add(waiter)
    if (!blobs.has(path)) {
      blobs.set(path, { bytes: null, error: null, loading: true })
      post({ type: 'bytes:get', path })
    }
    return () => {
      blobWaiters.delete(waiter)
    }
  }, [path])

  return blobs.get(path) ?? { bytes: null, error: null, loading: true }
}

/* ------------------------------------------------------------- network -- */

export interface PanelRequestOptions {
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}

/**
 * Call an HTTP API. The host makes the call; the panel never touches the network.
 *
 * Use this instead of `fetch`. Not as a house style — `fetch` inside a panel
 * *cannot* work: the frame's origin is `layers-panel://`, so every call is
 * cross-origin, and no API answers a preflight for a scheme it has never seen.
 * The host is a Node process with no origin and no preflight, so it just works.
 *
 * The host will only reach hosts the panel declared, so `permissions.net` in
 * `manifest.json` has to name them. A refusal comes back as `error`, never as a
 * throw and never as silence.
 *
 * ```js
 * const { ok, body, error } = await request('https://api.example.com/v1/rates')
 * if (ok) setRates(JSON.parse(body))
 * ```
 */
export function request(url: string, options: PanelRequestOptions = {}): Promise<PanelHttpResponse> {
  const id = (nextRequestId += 1)
  const payload: PanelHttpRequest = { url, ...options }
  return new Promise<PanelHttpResponse>((resolve) => {
    pending.set(id, resolve)
    post({ type: 'net:request', id, request: payload })
  })
}

export interface FetchResult<T> {
  /** Parsed body, when `parse` succeeded. */
  readonly data: T | null
  /** The raw response, or null while loading. */
  readonly response: PanelHttpResponse | null
  readonly error: string | null
  readonly loading: boolean
  /** Call again — for a refresh button, or a poll in an effect. */
  readonly reload: () => void
}

/**
 * The same call, as a hook, for the ordinary case: fetch on mount, render three
 * states, offer a way to ask again.
 *
 * `parse` defaults to `JSON.parse` because that is what an API returns; pass
 * something else for text or XML. A body that does not parse becomes `error`
 * rather than a thrown exception halfway through a render — a panel that throws
 * gets rolled back (DESIGN §12), and a malformed response is the API's news to
 * deliver, not a reason to lose the panel.
 *
 * Re-runs when the URL or the options change, compared by value: an options
 * object rebuilt inline every render is the normal way to call this, and
 * comparing by identity would turn it into an infinite request loop.
 */
export function usePanelFetch<T = unknown>(
  url: string,
  options: PanelRequestOptions = {},
  parse: (body: string) => T = JSON.parse as (body: string) => T,
): FetchResult<T> {
  const [result, setResult] = useState<{
    data: T | null
    response: PanelHttpResponse | null
    error: string | null
    loading: boolean
  }>({ data: null, response: null, error: null, loading: true })

  const [attempt, setAttempt] = useState(0)
  const key = JSON.stringify(options)
  // Held in a ref so `key` alone drives the effect: the parse function is almost
  // always an inline closure, and depending on it would refetch every render.
  const parser = useRef(parse)
  parser.current = parse

  useEffect(() => {
    let live = true
    setResult({ data: null, response: null, error: null, loading: true })

    void request(url, JSON.parse(key) as PanelRequestOptions).then((response) => {
      // The panel may have unmounted, or the url changed, while this was out.
      if (!live) return
      if (response.error !== null || !response.ok) {
        setResult({
          data: null,
          response,
          error:
            response.error ??
            `${String(response.status)} ${response.body?.slice(0, 200) ?? ''}`.trim(),
          loading: false,
        })
        return
      }
      try {
        setResult({
          data: parser.current(response.body ?? ''),
          response,
          error: null,
          loading: false,
        })
      } catch (error) {
        setResult({ data: null, response, error: String(error), loading: false })
      }
    })

    return () => {
      live = false
    }
  }, [url, key, attempt])

  const reload = useCallback(() => setAttempt((n) => n + 1), [])
  return { ...result, reload }
}

/**
 * Show a web page inside the panel.
 *
 * A separate grant from `net` — `permissions.embed` — because this is the one
 * kind of reach the host cannot broker: the frame loads the page itself, which
 * means running a third party's scripts inside the panel. Being allowed to read
 * an API is not that.
 *
 * The limit is the remote site's decision rather than the panel's: a page that
 * sends `X-Frame-Options: DENY` or a restrictive `frame-ancestors` refuses to be
 * framed at all, and most large sites do. There is no way around it from here —
 * that is what `useBrowser` is for, and `openExternal` when the page belongs in
 * a real browser.
 */
export function Embed({
  src,
  title = 'Embedded page',
  ...rest
}: {
  src: string
  title?: string
} & Omit<IframeHTMLAttributes<HTMLIFrameElement>, 'src' | 'title' | 'sandbox' | 'srcDoc'>): ReactElement {
  return createElement('iframe', {
    style: { border: 0, width: '100%', height: '100%' },
    ...rest,
    src,
    title,
    // The effective flags are the intersection with the panel frame's own, so
    // this cannot widen anything — it is here to state the intent, and to keep a
    // future loosening of the panel frame from silently reaching embedded pages.
    sandbox: 'allow-scripts allow-same-origin',
    referrerPolicy: 'no-referrer',
  })
}

/* ------------------------------------------------------------- browser -- */

export interface Browser extends BrowserState {
  /** Attach to the element that should hold the page. */
  readonly ref: (node: HTMLElement | null) => void
  navigate: (url: string) => void
  back: () => void
  forward: () => void
  reload: () => void
  stop: () => void
  /**
   * The page as rendered right now — `outerHTML` after scripts have run, not the
   * HTML the server sent. Fetching the URL instead would get a different
   * document for anything client-rendered or behind a login.
   *
   * Pair it with `useAction` to hand the page to the agent:
   * `useAction('get_page', () => web.page())`.
   */
  page: () => Promise<string>
  /** The same, as visible text. Far smaller, and usually what a model wants. */
  text: () => Promise<string>
}

/**
 * Drive a real browser surface inside the panel.
 *
 * Requires `permissions: { browse: true }`, which is the heaviest thing a panel
 * can declare — unlike `net` and `embed` it is not an allowlist, because a
 * browser goes wherever the person using it clicks.
 *
 * Use this, not `<Embed>`, whenever the page is not one you control. `<Embed>`
 * is an iframe, and most of the web refuses to be framed (`X-Frame-Options`) —
 * that is the blank rectangle, and no amount of trying makes it render. This is
 * a top-level browsing context, so nothing refuses it.
 *
 * The panel draws its own chrome and the surface fills whatever element you
 * attach `ref` to:
 *
 * ```jsx
 * const web = useBrowser('https://example.org')
 * return (
 *   <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
 *     <input value={typed} onChange={...} />
 *     <button onClick={() => web.navigate(typed)}>Go</button>
 *     <div ref={web.ref} style={{ flex: 1 }} />
 *   </div>
 * )
 * ```
 */
export function useBrowser(initialUrl: string): Browser {
  // Stable for the life of the component, and unique per surface: two browsers
  // in one panel must not be handed each other's navigation events.
  const id = useRef('')
  if (id.current === '') id.current = `s${String((nextSurfaceId += 1))}`

  const [state, setState] = useState<BrowserState>({
    url: initialUrl,
    title: '',
    loading: true,
    canGoBack: false,
    canGoForward: false,
    error: null,
  })
  // What the host has been told to show. Separate from `state.url`, which is
  // where the page actually went — a click inside the page moves the second
  // without moving the first, and conflating them yanks the user back.
  const [wanted, setWanted] = useState(initialUrl)

  const node = useRef<HTMLElement | null>(null)
  const box = useRef<string>('')

  useEffect(() => {
    surfaces.set(id.current, setState)
    const surface = id.current
    return () => {
      surfaces.delete(surface)
      post({ type: 'browser:release', surface })
    }
  }, [])

  /**
   * Report where the surface should sit, in this frame's coordinates.
   *
   * Polled through a ResizeObserver *and* scroll, because neither alone is
   * enough: the element moves when the panel is resized, and it also moves when
   * something above it scrolls without changing size at all. Sent only when the
   * rectangle actually changed — this fires often, and the host re-renders on it.
   */
  useEffect(() => {
    const place = (): void => {
      const element = node.current
      if (element === null) return
      const { x, y, width, height } = element.getBoundingClientRect()
      const visible = width > 0 && height > 0
      const rect = visible ? { x, y, width, height } : null
      const signature = `${wanted}|${JSON.stringify(rect)}`
      if (signature === box.current) return
      box.current = signature
      post({ type: 'browser:place', surface: id.current, url: wanted, rect })
    }

    place()
    const observer = new ResizeObserver(place)
    if (node.current !== null) observer.observe(node.current)
    observer.observe(document.documentElement)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [wanted])

  const ref = useCallback((next: HTMLElement | null) => {
    node.current = next
    // Force the next `place` to send: the element changed, so the cached
    // rectangle describes something that is no longer on screen.
    box.current = ''
  }, [])

  const act = useCallback((action: 'back' | 'forward' | 'reload' | 'stop'): void => {
    post({ type: 'browser:act', surface: id.current, action })
  }, [])

  return {
    ...state,
    ref,
    navigate: useCallback((url: string) => {
      // Typing "example.com" into an address bar means https, everywhere else in
      // the world. A panel should not have to reimplement that.
      const target = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`
      setWanted(target)
      post({ type: 'browser:act', surface: id.current, action: 'navigate', url: target })
    }, []),
    back: useCallback(() => act('back'), [act]),
    forward: useCallback(() => act('forward'), [act]),
    reload: useCallback(() => act('reload'), [act]),
    stop: useCallback(() => act('stop'), [act]),
    page: useCallback(() => read(id.current, 'html'), []),
    text: useCallback(() => read(id.current, 'text'), []),
  }
}

/**
 * Rejects rather than returning an error field, unlike the rest of this module.
 *
 * This one is nearly always awaited inside an action handler, where a throw is
 * exactly right: it becomes the error the agent sees, with the reason intact,
 * instead of the handler returning the string "null" and looking like a page
 * that happened to be empty.
 */
function read(surface: string, as: 'html' | 'text'): Promise<string> {
  const call = `r${String((nextReadId += 1))}`
  return new Promise<string>((resolve, reject) => {
    reads.set(call, ({ content, error }) => {
      if (error !== null) reject(new Error(error))
      else resolve(content ?? '')
    })
    post({ type: 'browser:read', surface, call, as })
  })
}

/**
 * Open a URL in the user's browser.
 *
 * A panel frame can neither open a window nor navigate itself, so the two
 * obvious ways to write a link both fail, and neither fails loudly:
 * `<a target="_blank">` is dropped by the sandbox with nothing but a console
 * line, and a plain `<a href>` tries to replace the panel with a page the frame
 * has no way to load. Links go through here instead — the host vets the URL and
 * hands it to the OS. Only http and https are opened.
 *
 * `ExternalLink` is the easier way to reach this; use `openExternal` directly
 * when the thing being clicked is not an anchor.
 */
export function openExternal(url: string): void {
  post({ type: 'open:external', url })
}

/**
 * An anchor that actually opens.
 *
 * Worth having as a component rather than a documented idiom, because the idiom
 * is easy to half-remember: an `<a>` that calls `openExternal` but forgets to
 * preventDefault opens the link *and* navigates the panel away from itself.
 */
export function ExternalLink({
  href,
  children,
  ...rest
}: {
  href: string
  children?: ReactNode
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'target' | 'children'>): ReactElement {
  return createElement(
    'a',
    {
      ...rest,
      href,
      onClick: (event: MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault()
        openExternal(href)
      },
    },
    children,
  )
}

/** Called by the generated boot module. Not part of the panel-author surface. */
export function mount(Component: ComponentType): void {
  const container = document.getElementById('panel-root')
  if (container === null) throw new Error('panel-root missing')

  post({ type: 'state:get' })

  // React swallows render failures into its own reporting rather than throwing
  // where `window.onerror` would see it, so it has to be asked directly.
  const root = createRoot(container, {
    onUncaughtError: (error) => post({ type: 'error', message: String(error) }),
    onCaughtError: (error) => post({ type: 'error', message: String(error) }),
  })
  root.render(createElement(Component))

  // Reported after a frame, so a component that throws on its first render is a
  // failure rather than a `ready` immediately contradicted by an error.
  requestAnimationFrame(() => post({ type: 'ready' }))
}
