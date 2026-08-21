import { useEffect, useRef, useState } from 'react'
import { PANEL_SCHEME, type PanelInbound, type PanelOutbound } from '@shared/panel'
import { registerPanelFrame } from '@/panelBus'

export type PanelStatus = 'loading' | 'ready' | 'failed'

/** Generous for a mount; short enough that a wedged panel is not forever. */
const MOUNT_TIMEOUT_MS = 6000

interface PanelFrameProps {
  readonly id: string
  /** Bumped to reload the frame; state survives because the host holds it. */
  readonly version: number
  readonly onStatus: (id: string, status: PanelStatus, message?: string) => void
}

/**
 * Hosts one panel. The frame is cross-origin (its own scheme), so this component
 * is the panel's entire connection to the app: it relays state to and from the
 * host and reports the panel's health. It never reaches into the frame.
 */
export function PanelFrame({ id, version, onStatus }: PanelFrameProps): React.JSX.Element {
  const frame = useRef<HTMLIFrameElement>(null)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    setFailure(null)
    onStatus(id, 'loading')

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
        case 'ready': {
          if (settled) return
          settled = true
          clearTimeout(timer)
          onStatus(id, 'ready')
          // It mounted, so this version is worth being able to return to.
          void window.layers.panels.accept(id)
          return
        }
        case 'error': {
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
    const unregister = registerPanelFrame(id, (name, args) => {
      frame.current?.contentWindow?.postMessage({ type: 'action', name, args }, '*')
    })

    return () => {
      clearTimeout(timer)
      unregister()
      window.removeEventListener('message', listener)
    }
  }, [id, version, onStatus])

  return (
    <div className="relative h-full w-full">
      <iframe
        ref={frame}
        title={id}
        // `allow-same-origin` keeps the frame on its own scheme origin rather
        // than an opaque one, so its import map resolves; it is still a
        // different origin from the shell, so it cannot reach into the app.
        sandbox="allow-scripts allow-same-origin"
        src={`${PANEL_SCHEME}://panel/${id}/?v=${String(version)}`}
        className="h-full w-full border-0 bg-transparent"
      />
      {failure !== null && (
        <div className="absolute inset-0 overflow-auto bg-raised/95 p-3">
          <p className="font-mono text-[11px] break-words text-danger">{failure}</p>
        </div>
      )}
    </div>
  )
}
