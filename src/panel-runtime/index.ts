/**
 * The module every panel imports, bundled once and served to each panel frame.
 *
 * One module answers three specifiers — `react`, `react/jsx-runtime`, and
 * `@layers/panel` — because the frame's import map points all three here. That
 * keeps a panel's dependency surface to exactly what the host vetted: there is
 * no npm inside a panel (DESIGN §5).
 */
import { createElement, useCallback, useEffect, useRef, useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import type { PanelInbound, PanelOutbound } from '../shared/panel'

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

type ActionHandler = (args: Record<string, unknown>) => void
const actions = new Map<string, ActionHandler>()

window.addEventListener('message', (event: MessageEvent<PanelInbound>) => {
  if (event.data.type === 'state') {
    state = event.data.value
    hydrated = true
    notify()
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

  if (event.data.type === 'action') {
    const handler = actions.get(event.data.name)
    // A declared action with no handler is a manifest that drifted ahead of the
    // code — worth reporting, not worth crashing over.
    if (handler === undefined) {
      post({ type: 'error', message: `No handler registered for action "${event.data.name}"` })
      return
    }
    try {
      handler(event.data.args)
    } catch (error) {
      post({ type: 'error', message: String(error) })
    }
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

/**
 * Panel-local state, persisted by the host to `state.json`.
 *
 * This is also what makes reload cheap: because state lives outside the frame,
 * a remount restores it, so the host never needs to preserve anything itself.
 */
export function usePanelState<T>(key: string, initial: T): [T, (next: T) => void] {
  const [, bump] = useState(0)

  useEffect(() => {
    const subscriber = (): void => bump((n) => n + 1)
    subscribers.add(subscriber)
    return () => {
      subscribers.delete(subscriber)
    }
  }, [])

  const value = (hydrated && key in state ? state[key] : initial) as T

  const set = useCallback(
    (next: T) => {
      state = { ...state, [key]: next }
      notify()
      post({ type: 'state:set', patch: { [key]: next } })
    },
    [key],
  )

  return [value, set]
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
