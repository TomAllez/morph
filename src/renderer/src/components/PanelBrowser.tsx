import { useEffect, useRef } from 'react'
import type { BrowserRect, BrowserState } from '@shared/panel'

/**
 * One real browser surface, drawn over a panel's frame (DESIGN §4).
 *
 * Why this is not an iframe: a page that sends `X-Frame-Options` refuses to be
 * framed at all, and most of the web does. A `<webview>` is a *top-level*
 * browsing context in its own process, so that header does not apply to it —
 * which is the entire reason this file exists.
 *
 * Why it is not a `WebContentsView`: those are composited above the whole
 * window, and this app floats the chat and the dock over the panel canvas. A
 * native view would punch through both. A webview is an ordinary DOM element,
 * so it clips, scrolls and stacks like everything else.
 *
 * The element is created imperatively rather than in JSX. `<webview>` is not a
 * React intrinsic, and everything worth doing with it — `loadURL`, `goBack`,
 * its navigation events — is imperative anyway. Keeping that in one file also
 * keeps the least-supported API in Electron's surface swappable: if `<webview>`
 * ever goes away, this component is what gets rewritten, and nothing else.
 */

/** Electron's webview element, narrowed to what this component actually uses. */
interface WebviewElement extends HTMLElement {
  src: string
  loadURL(url: string): Promise<void>
  getURL(): string
  getTitle(): string
  goBack(): void
  goForward(): void
  reload(): void
  stop(): void
  canGoBack(): boolean
  canGoForward(): boolean
  executeJavaScript(code: string): Promise<unknown>
}

/**
 * A page read is capped, because the caller is usually a language model and an
 * uncapped one is a megabyte of markup nobody can use. Truncation is announced
 * in the returned text rather than done silently.
 */
const MAX_PAGE_CHARS = 400_000

export interface PanelBrowserHandle {
  back(): void
  forward(): void
  reload(): void
  stop(): void
  navigate(url: string): void
  /** The page as it is right now — after scripts, not as it was served. */
  read(as: 'html' | 'text'): Promise<{ content: string | null; error: string | null }>
}

interface PanelBrowserProps {
  /** Scopes the cookie jar. One panel's logins are not another panel's. */
  readonly panelId: string
  readonly surface: string
  readonly url: string
  /** Null while the panel is not showing it; the surface is kept, just hidden. */
  readonly rect: BrowserRect | null
  readonly onState: (surface: string, state: BrowserState) => void
  /** Hands the imperative controls up, so `browser:act` can reach this surface. */
  readonly onReady: (surface: string, handle: PanelBrowserHandle | null) => void
}

/** A browser surface may only ever be pointed at the web. */
function navigable(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function PanelBrowser({
  panelId,
  surface,
  url,
  rect,
  onState,
  onReady,
}: PanelBrowserProps): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<WebviewElement | null>(null)
  /**
   * Whether the guest process is up.
   *
   * Every method on a `<webview>` throws until `dom-ready`, and in StrictMode
   * the mount effect runs twice — so an element can exist, be torn down, and be
   * replaced by a fresh one that is not ready yet, all before a `url` change
   * lands. Anything touching the element checks this first.
   */
  const live = useRef(false)
  /** Where the panel wants the surface, whether or not it can go there yet. */
  const wanted = useRef(url)
  /**
   * The last URL actually handed to the guest — including the initial `src`.
   *
   * Deliberately not "where the page is". This is a record of what *we* asked
   * for, so that asking twice for the same thing is a no-op no matter where the
   * page subsequently went. It is what stops a redirect from being read as a
   * pending navigation.
   */
  const issued = useRef(url)
  /** Set by the mount effect; the URL effect calls it rather than duplicating it. */
  const syncing = useRef<() => void>(() => undefined)

  // Held in refs so the element is built exactly once: re-creating it on a
  // parent re-render would throw away the page and its history mid-browse.
  const report = useRef(onState)
  report.current = onState
  const ready = useRef(onReady)
  ready.current = onReady

  useEffect(() => {
    const container = host.current
    if (container === null) return

    const element = document.createElement('webview') as WebviewElement
    // From `wanted`, not the `url` prop: a navigation issued before the guest
    // came up belongs in the initial load rather than being replayed after it.
    const first = navigable(wanted.current) ? wanted.current : 'about:blank'
    element.setAttribute('src', first)
    issued.current = first
    // Its own persistent jar, per panel. A browser panel means real logins, and
    // they have no business being visible to the next panel the agent writes.
    element.setAttribute('partition', `persist:panel-${panelId}`)
    // `allowpopups` is deliberately never set. It is presence-based, so
    // `setAttribute('allowpopups', 'false')` would *enable* popups — a page
    // opening windows behind the panel canvas that the user cannot see.
    element.style.width = '100%'
    element.style.height = '100%'
    element.style.display = 'flex'

    const publish = (patch: Partial<BrowserState> = {}): void => {
      // These throw until the guest is attached and `dom-ready` has fired, and
      // `did-start-loading` can beat that. A dropped early update is harmless —
      // the next navigation event reports the same thing.
      try {
        report.current(surface, {
          url: element.getURL(),
          title: element.getTitle(),
          loading: false,
          canGoBack: element.canGoBack(),
          canGoForward: element.canGoForward(),
          error: null,
          ...patch,
        })
      } catch {
        /* Not ready yet. */
      }
    }

    /**
     * Point the surface at whatever the panel last asked for.
     *
     * Gated on `dom-ready` because every method on a webview — `getURL`,
     * `loadURL`, `canGoBack` — throws until the guest process exists. The
     * initial URL rides on the `src` attribute instead, which is the one way in
     * that does not need the guest to be up yet; this only handles the panel
     * re-pointing an already-running surface.
     *
     * The comparison is against the last URL *issued*, never against
     * `getURL()`. That distinction is the whole correctness of this function.
     * Where the page actually is diverges from what was asked for the instant
     * anything normal happens — a redirect, an added trailing slash, a link the
     * user clicked — and comparing against it means every `dom-ready` finds a
     * mismatch, navigates again, and fires another `dom-ready`. That is not an
     * edge case: `https://example.com` becomes `https://example.com/` on the
     * first load, so it loops on essentially every URL.
     */
    const sync = (): void => {
      if (!live.current || !navigable(wanted.current)) return
      if (wanted.current === issued.current) return
      issued.current = wanted.current
      void element.loadURL(wanted.current).catch(() => undefined)
    }
    syncing.current = sync

    const attached = (): void => {
      live.current = true
      sync()
      publish()
    }

    const started = (): void => publish({ loading: true })
    const stopped = (): void => publish()
    const navigated = (): void => publish()
    const titled = (): void => publish()
    const failed = (event: Event): void => {
      const { errorDescription, isMainFrame } = event as Event & {
        errorDescription?: string
        isMainFrame?: boolean
      }
      // An aborted load is usually the user navigating again, not a failure.
      if (errorDescription === undefined || errorDescription === 'ERR_ABORTED') return
      // Fires for every subframe and subresource too; only the page's own
      // failure is the panel's news. `isMainFrame` is the event's own answer to
      // that — comparing URLs instead gets it wrong the moment one redirects.
      if (isMainFrame === false) return
      publish({ loading: false, error: errorDescription })
    }
    // A page may not walk the surface off the web — `file:` in a browsing
    // context inside the app is a local file reader nobody granted.
    const guard = (event: Event): void => {
      const { url: target } = event as Event & { url?: string }
      if (target !== undefined && !navigable(target)) event.preventDefault()
    }

    element.addEventListener('dom-ready', attached)
    element.addEventListener('did-start-loading', started)
    element.addEventListener('did-stop-loading', stopped)
    element.addEventListener('did-navigate', navigated)
    element.addEventListener('did-navigate-in-page', navigated)
    element.addEventListener('page-title-updated', titled)
    element.addEventListener('did-fail-load', failed)
    element.addEventListener('will-navigate', guard)

    container.appendChild(element)
    view.current = element

    // Every one of these throws before the guest exists. A control clicked
    // during that window does nothing, which is the correct outcome — there is
    // nothing yet to go back from.
    ready.current(surface, {
      back: () => void (live.current && element.canGoBack() && element.goBack()),
      forward: () => void (live.current && element.canGoForward() && element.goForward()),
      reload: () => void (live.current && element.reload()),
      stop: () => void (live.current && element.stop()),
      navigate: (next) => {
        if (!navigable(next)) return
        // Recorded even when the guest is not up yet, so `dom-ready` picks it up.
        wanted.current = next
        if (!live.current) return
        // Forced rather than routed through `sync`, because this is someone
        // pressing Go. If they clicked a link and then asked for the original
        // address again, "we already sent you there" is the wrong answer.
        // Marking it issued keeps the prop-driven `sync` that follows a no-op.
        issued.current = next
        void element.loadURL(next).catch(() => undefined)
      },
      /**
       * Read the live DOM, not the served HTML.
       *
       * `outerHTML` after scripts have run is what the user is actually looking
       * at; refetching the URL would get a different document — the pre-render
       * shell for anything client-side, or a login page for anything the user
       * is signed into.
       *
       * Logged with the origin and size on purpose. This is the one capability
       * that hands authenticated third-party content to the agent, and "what
       * did it just read" should be answerable without instrumenting anything.
       */
      read: async (as) => {
        if (!live.current) return { content: null, error: 'The page is not loaded yet.' }
        try {
          const code =
            as === 'text'
              ? 'document.body ? document.body.innerText : ""'
              : 'document.documentElement.outerHTML'
          const raw = await element.executeJavaScript(code)
          const content = typeof raw === 'string' ? raw : String(raw)
          const capped =
            content.length > MAX_PAGE_CHARS
              ? `${content.slice(0, MAX_PAGE_CHARS)}\n\n[truncated at ${String(MAX_PAGE_CHARS)} characters of ${String(content.length)}]`
              : content
          let origin = 'unknown'
          try {
            origin = new URL(element.getURL()).origin
          } catch {
            /* Nothing loaded. */
          }
          console.log(
            `[layers:browser ${panelId}] read ${as} from ${origin} (${String(content.length)} chars)`,
          )
          return { content: capped, error: null }
        } catch (error) {
          return { content: null, error: error instanceof Error ? error.message : String(error) }
        }
      },
    })

    return () => {
      ready.current(surface, null)
      live.current = false
      element.removeEventListener('dom-ready', attached)
      element.removeEventListener('did-start-loading', started)
      element.removeEventListener('did-stop-loading', stopped)
      element.removeEventListener('did-navigate', navigated)
      element.removeEventListener('did-navigate-in-page', navigated)
      element.removeEventListener('page-title-updated', titled)
      element.removeEventListener('did-fail-load', failed)
      element.removeEventListener('will-navigate', guard)
      element.remove()
      view.current = null
    }
  }, [panelId, surface])

  // Driven as a prop so a panel can re-point its surface declaratively. The work
  // happens in `sync`, which knows whether the guest is up; doing it here is what
  // threw "must be attached to the DOM and the dom-ready event emitted", because
  // in StrictMode this runs against an element the mount effect just recreated.
  useEffect(() => {
    wanted.current = url
    syncing.current()
  }, [url])

  return (
    <div
      ref={host}
      // Hidden rather than unmounted: the surface keeps its page and its history
      // while the panel is scrolled away or showing another tab.
      style={
        rect === null
          ? { display: 'none' }
          : {
              position: 'absolute',
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
              display: 'flex',
              overflow: 'hidden',
            }
      }
    />
  )
}
