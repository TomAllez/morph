import { useCallback, useEffect, useRef, useState } from 'react'
import {
  PANEL_SCHEME,
  type BrowserRect,
  type BrowserState,
  type PanelInbound,
  type PanelOutbound,
} from '@shared/panel'
import { DOCUMENT_INPUT } from '@shared/wiring'
import { registerPanelFrame } from '@/panelBus'
import { PanelBrowser, type PanelBrowserHandle } from './PanelBrowser'

export type PanelStatus = 'loading' | 'ready' | 'failed'

/** Generous for a mount; short enough that a wedged panel is not forever. */
const MOUNT_TIMEOUT_MS = 6000

interface PanelFrameProps {
  readonly id: string
  /** Bumped to reload the frame; state survives because the host holds it. */
  readonly version: number
  /**
   * The document routed to this panel, or null (DESIGN §14).
   *
   * Delivered as a declared input rather than baked into the frame URL, which is
   * what lets a second document arrive without reloading — a reload would take
   * the panel's scroll, selection and parse with it, to deliver a string.
   */
  readonly documentPath: string | null
  readonly onStatus: (id: string, status: PanelStatus, message?: string) => void
}

/**
 * Hosts one panel. The frame is cross-origin (its own scheme), so this component
 * is the panel's entire connection to the app: it relays state to and from the
 * host and reports the panel's health. It never reaches into the frame.
 */
export function PanelFrame({
  id,
  version,
  documentPath,
  onStatus,
}: PanelFrameProps): React.JSX.Element {
  const frame = useRef<HTMLIFrameElement>(null)
  const [failure, setFailure] = useState<string | null>(null)

  /**
   * Whether the frame has said `ready`, and what document it should be holding.
   *
   * Both refs, because inputs have to be *replayed*. A panel is routed a document
   * before its frame has loaded — that is the ordinary case, since routing is
   * what opens it — and a message posted into a window that has not run its
   * script yet is simply lost. So the value is kept here and sent on `ready`, and
   * again whenever it changes after that.
   */
  const ready = useRef(false)
  const wanted = useRef(documentPath)
  wanted.current = documentPath

  const sendInput = useCallback((name: string, value: unknown) => {
    frame.current?.contentWindow?.postMessage(
      { type: 'input', name, value } satisfies PanelInbound,
      '*',
    )
  }, [])

  // A change once the frame is up. Before it is up, `ready` handles it instead —
  // and sending in both places would be a duplicate message, not a missing one.
  useEffect(() => {
    if (ready.current) sendInput(DOCUMENT_INPUT, documentPath)
  }, [documentPath, sendInput])

  /**
   * Browser surfaces this panel has asked for (DESIGN §4).
   *
   * Held here rather than inside the frame because the frame *cannot* hold one:
   * a nested browsing context is exactly what a page sending X-Frame-Options
   * refuses to be. The shell draws them over the frame instead.
   */
  const [surfaces, setSurfaces] = useState<
    ReadonlyMap<string, { url: string; rect: BrowserRect | null }>
  >(new Map())
  /**
   * Whether the manifest grants it. Re-read per version, like everything else.
   *
   * A ref, not state: nothing renders from it, and as a dependency of the effect
   * that sets it, it would re-run itself forever.
   */
  const mayBrowse = useRef(false)
  const handles = useRef(new Map<string, PanelBrowserHandle>())

  const onSurfaceReady = useCallback((surface: string, handle: PanelBrowserHandle | null) => {
    if (handle === null) handles.current.delete(surface)
    else handles.current.set(surface, handle)
  }, [])

  const onSurfaceState = useCallback(
    (surface: string, state: BrowserState) => {
      frame.current?.contentWindow?.postMessage(
        { type: 'browser:state', surface, state } satisfies PanelInbound,
        '*',
      )
    },
    [],
  )

  useEffect(() => {
    setFailure(null)
    onStatus(id, 'loading')
    // A reload may have changed what the panel is; its old surfaces are not
    // this version's, and its grant may have been revoked between the two.
    setSurfaces(new Map())
    mayBrowse.current = false
    // A reloading frame has not said `ready` yet, so the input owes a replay.
    ready.current = false

    let current = true
    void window.layers.panels
      .manifest(id)
      .then((manifest) => {
        if (current) mayBrowse.current = manifest.permissions.browse
      })
      .catch(() => undefined)

    let settled = false

    // A panel that neither mounts nor errors is the runaway case isolation was
    // chosen for: it cannot report, so the host has to decide for it.
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      const message = `Panel did not mount within ${String(MOUNT_TIMEOUT_MS / 1000)}s`
      setFailure(message)
      onStatus(id, 'failed', message)
      void window.layers.panels.rollback(id)
    }, MOUNT_TIMEOUT_MS)

    async function handle(event: MessageEvent<PanelOutbound>): Promise<void> {
      // Only this frame's window may speak for this panel.
      if (frame.current === null || event.source !== frame.current.contentWindow) return

      const send = (message: PanelInbound): void => {
        frame.current?.contentWindow?.postMessage(message, '*')
      }

      switch (event.data.type) {
        case 'state:get': {
          send({ type: 'state', value: await window.layers.panels.getState(id) })
          return
        }
        case 'state:set': {
          await window.layers.panels.setState(id, event.data.patch)
          return
        }
        case 'file:get': {
          const { text, error } = await window.layers.panels.readFile(event.data.path)
          send({ type: 'file', path: event.data.path, text, error })
          return
        }
        case 'bytes:get': {
          const { bytes, error } = await window.layers.panels.readBytes(event.data.path)
          send({ type: 'bytes', path: event.data.path, bytes, error })
          return
        }
        case 'net:request': {
          // The check at the top of this handler — that the message came from
          // this frame's window — is what makes the call attributable to this
          // panel. Main re-reads that panel's manifest and decides; nothing the
          // frame said about who it is travels any further than here.
          const response = await window.layers.panels.request(id, event.data.request)
          send({ type: 'net:response', id: event.data.id, response })
          return
        }
        case 'browser:place': {
          // The grant is checked here, not in the frame: a panel asking for a
          // browser is a panel making a claim, and the shell is what decides.
          if (!mayBrowse.current) {
            console.warn(
              `[layers:panel ${id}] refused a browser surface — add "permissions": { "browse": true } to manifest.json`,
            )
            return
          }
          const { surface, url, rect } = event.data
          setSurfaces((existing) => new Map(existing).set(surface, { url, rect }))
          return
        }
        case 'browser:act': {
          const handle = handles.current.get(event.data.surface)
          if (handle === undefined) return
          const { action } = event.data
          if (action === 'navigate') handle.navigate(event.data.url ?? '')
          else handle[action]()
          return
        }
        case 'action:result': {
          const { call, value, error } = event.data
          await window.layers.panels.actionResult(call, value, error)
          return
        }
        case 'browser:read': {
          const { surface, call, as } = event.data
          const handle = handles.current.get(surface)
          const result =
            handle === undefined
              ? { content: null, error: 'That browser surface is not on screen.' }
              : await handle.read(as)
          send({ type: 'browser:page', call, ...result })
          return
        }
        case 'browser:release': {
          const { surface } = event.data
          setSurfaces((existing) => {
            if (!existing.has(surface)) return existing
            const next = new Map(existing)
            next.delete(surface)
            return next
          })
          return
        }
        case 'open:external': {
          // The frame's sandbox withholds both navigation and popups, so a link
          // inside a panel can only leave by asking. The check above — that this
          // message came from this frame's window — is what makes the request
          // attributable to a specific panel; main decides what it may open.
          try {
            await window.layers.panels.openExternal(event.data.url)
          } catch (error) {
            // A refused link is a bad link, not a broken panel: reporting it as
            // a panel error would roll back working code over a typo'd href.
            console.warn(`[layers:panel ${id}] ${String(error)}`)
          }
          return
        }
        case 'ready': {
          if (settled) return
          settled = true
          clearTimeout(timer)
          // Before `onStatus`, so the panel has its document by the time anything
          // reacts to it being up. A reload lands here too, which is what makes
          // the input survive one.
          ready.current = true
          if (wanted.current !== null) sendInput(DOCUMENT_INPUT, wanted.current)
          onStatus(id, 'ready')
          // It mounted, so this version is worth being able to return to.
          void window.layers.panels.accept(id)
          return
        }
        case 'log': {
          void window.layers.panels.log(id, event.data.level, event.data.text)
          return
        }
        case 'error': {
          // Recorded before the settled check, and regardless of it. A panel that
          // mounts cleanly and then throws on a click reported nothing anywhere
          // before this line existed — the verdict path below is one-shot by
          // design, and the log is what the *second* failure lands in.
          void window.layers.panels.log(id, 'error', event.data.message)
          if (settled) return
          settled = true
          clearTimeout(timer)
          setFailure(event.data.message)
          onStatus(id, 'failed', event.data.message)
          // Restoring writes panel.jsx, which the watcher turns into a reload.
          void window.layers.panels.rollback(id)
          return
        }
      }
    }

    const listener = (event: MessageEvent<PanelOutbound>): void => void handle(event)
    window.addEventListener('message', listener)

    // Controls render in the panel's chrome, outside this frame; this is how
    // they reach the handler inside it.
    const unregister = registerPanelFrame(id, (name, args, call) => {
      frame.current?.contentWindow?.postMessage({ type: 'action', name, args, call }, '*')
    })

    return () => {
      current = false
      clearTimeout(timer)
      unregister()
      window.removeEventListener('message', listener)
    }
  }, [id, version, onStatus, sendInput])

  return (
    <div className="relative h-full w-full">
      <iframe
        ref={frame}
        title={id}
        /*
          `allow-same-origin` keeps the frame on its own scheme origin rather
          than an opaque one, so its import map resolves; it is still a
          different origin from the shell, so it cannot reach into the app.

          `allow-forms` is granted for one reason: without it Chromium blocks
          the submission *and logs a warning on every Enter keypress in an
          input*, which is what an address bar or a search box is. A generated
          panel writing an ordinary <form onSubmit> is not doing anything wrong.
          What it does not buy is a way out — `form-action 'none'` in the panel
          CSP means a submit still cannot navigate or post anywhere. The handler
          runs, the exfiltration path does not exist. Granting the sandbox flag
          without that CSP directive would open a hole around `connect-src`,
          since `form-action` does not fall back to `default-src`.
        */
        sandbox="allow-scripts allow-same-origin allow-forms"
        src={`${PANEL_SCHEME}://panel/${id}/?v=${String(version)}`}
        className="h-full w-full border-0 bg-transparent"
      />
      {/*
        Drawn over the frame, in the frame's own coordinates — the panel reports
        the rectangle it wants and this div is exactly the frame's box. Ordinary
        DOM, so the chat and dock still float above it.
      */}
      {[...surfaces].map(([surface, { url, rect }]) => (
        <PanelBrowser
          key={surface}
          panelId={id}
          surface={surface}
          url={url}
          rect={rect}
          onState={onSurfaceState}
          onReady={onSurfaceReady}
        />
      ))}
      {failure !== null && (
        <div className="absolute inset-0 overflow-auto bg-raised/95 p-3">
          <p className="font-mono text-[11px] break-words text-danger">{failure}</p>
        </div>
      )}
    </div>
  )
}
