import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DocumentRail } from '@/components/DocumentRail'
import { Panel } from '@/components/Panel'
import { PanelDock } from '@/components/PanelDock'
import { PanelFrame, type PanelStatus } from '@/components/PanelFrame'
import { Workspace } from '@/components/Workspace'
import { Chat } from '@/features/Chat'
import { Conversation } from '@/features/Conversation'
import { ProjectGate } from '@/features/ProjectGate'
import { Settings } from '@/features/Settings'
import {
  clampToViewport,
  DEFAULT_HINTS,
  place,
  reflow,
  type Rect,
  type Size,
} from '@/layout/engine'
import { invokePanelAction } from '@/panelBus'
import { useChatAttention } from '@/useChatAttention'
import { useFileDrop } from '@/useFileDrop'
import { EMPTY_TREE, type DocumentTree } from '@shared/documents'
import { withAttachments, type AttachedFile } from '@shared/files'
import {
  accepts,
  DOCUMENT_STATE_KEY,
  EMPTY_WIRING,
  resolveDocument,
  type Wiring,
} from '@shared/wiring'
import type { AgentEvent } from '@shared/agent'
import { DEFAULT_AGENT_SETTINGS, type ProviderName } from '@shared/provider'
import type { StoredMessage } from '@shared/conversation'
import { LAYOUT_SCHEMA_VERSION, type PanelPlacement } from '@shared/layout'
import type {
  BuildStep,
  PanelCatalogEntry,
  PanelDescriptor,
  PanelManifest,
} from '@shared/panel'
import type { Project } from '@shared/project'

const SAVE_DEBOUNCE_MS = 400
/** Must match the Workspace grid transition. */
const DOCK_TRANSITION_MS = 500

/** Temporary scaffold: spawns a panel so layout is exercisable before the agent
 *  can create them. An explicit command, not a simulated assistant. */
const PANEL_COMMAND = /^\/panel\b\s*(.*)$/
const SETTINGS_COMMAND = /^\/settings\b\s*$/
const NEW_COMMAND = /^\/new\b\s*$/

/**
 * Adding files is the one call here that can genuinely fail — main refuses a
 * folder that is no longer a project, which happens if it moved or lost its
 * `.layers/` while open. The workspace has no error surface yet, so this at
 * least keeps it out of the unhandled-rejection channel and somewhere a
 * bug report can quote. A failure shows as no chip appearing.
 */
function reportAttachFailure(error: unknown): void {
  console.error('Could not add files:', error)
}

/**
 * The same treatment for a refused routing write. The document still opens — the
 * panel is on the canvas and has its input — so what was lost is only that the
 * choice will not survive a restart, which is not worth interrupting for.
 */
function reportRoutingFailure(error: unknown): void {
  console.error('Could not record which panel opens that document:', error)
}

export function App(): React.JSX.Element {
  const [project, setProject] = useState<Project | null>(null)
  const [messages, setMessages] = useState<readonly StoredMessage[]>([])
  /**
   * Dropped, copied into the project, and waiting on a message to go with them.
   * Held here rather than in the composer because the drop listener is
   * window-wide: you can drop on the canvas, and the composer still learns of it.
   */
  const [staged, setStaged] = useState<readonly AttachedFile[]>([])
  const [panels, setPanels] = useState<readonly PanelPlacement[]>([])
  /**
   * Panels closed but remembered — kept so reopening restores the arrangement
   * you chose rather than wherever the engine next finds room (DESIGN §7).
   */
  const [closed, setClosed] = useState<readonly PanelPlacement[]>([])
  /** Every panel on disk, open or not. What the dock is drawn from. */
  const [catalog, setCatalog] = useState<readonly PanelCatalogEntry[]>([])
  /** The project's own documents. What the rail is drawn from (DESIGN §14). */
  const [documents, setDocuments] = useState<DocumentTree>(EMPTY_TREE)
  const [railOpen, setRailOpen] = useState(false)
  /** An unsent ask, put in the composer by a double-click nothing could route. */
  const [prefill, setPrefill] = useState<{ text: string; at: number } | null>(null)
  /** The routing overrides someone chose. Defaults are scanned, not stored (§14). */
  const [wiring, setWiring] = useState<Wiring>(EMPTY_WIRING)
  /**
   * Which document each panel is currently showing.
   *
   * Persisted into each panel's own `state.json`, under a host-reserved key —
   * machine-local and already gitignored, which is where it belongs: the file you
   * were reading is not a team fact, so it must not travel in a committed layout.
   */
  const [documentOf, setDocumentOf] = useState<Readonly<Record<string, string>>>({})
  /**
   * Panels most-recently routed to, first. Breaks a tie between two panels that
   * both claim a format — there is no principled answer to `*.csv` against
   * `*.csv`, so the honest fallback is the one you last used. In memory only: a
   * tie-break is a convenience, and persisting it would commit a preference
   * nobody expressed.
   */
  const recency = useRef<readonly string[]>([])
  const [restoring, setRestoring] = useState(true)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Which panel the composer is addressing. Null means the project (DESIGN §6:
  // routing is explicit, because guessing corrupts either the panel or the
  // project thread).
  const [talkingTo, setTalkingTo] = useState<string | null>(null)
  const [panelThread, setPanelThread] = useState<readonly StoredMessage[]>([])
  const [revising, setRevising] = useState<Readonly<Record<string, boolean>>>({})
  // The turn in flight. Kept out of `messages` so a cancelled or failed reply
  // never reaches the persisted thread.
  const [streaming, setStreaming] = useState<
    { turnId: string; text: string; by: ProviderName } | null
  >(null)
  /**
   * Who answers the next message.
   *
   * Held in the shell because three surfaces show it — the composer, a panel's
   * Edit control, and a reply as it streams — and all three mean the same thing
   * by it: the backend a message sent *now* would reach. What each finished
   * message says is a different fact, kept on the message itself.
   */
  const [provider, setProvider] = useState<ProviderName>(DEFAULT_AGENT_SETTINGS.provider)
  const [versions, setVersions] = useState<Readonly<Record<string, number>>>({})
  const [status, setStatus] = useState<Readonly<Record<string, PanelStatus>>>({})
  const [manifests, setManifests] = useState<Readonly<Record<string, PanelManifest>>>({})
  const [buildSteps, setBuildSteps] = useState<Readonly<Record<string, readonly BuildStep[]>>>(
    {},
  )
  // The last build's steps as recorded on disk, for the panel being talked to.
  // Kept apart from the live stream rather than merged into it: `isBuilding`
  // reads that stream, and a build that died with the app would otherwise leave
  // a panel saying "Building…" with nothing left to finish it.
  const [recordedSteps, setRecordedSteps] = useState<readonly BuildStep[]>([])

  // Read by the agent event handler, which is subscribed once and must not
  // close over a stale project — and must not reach for it through a state
  // updater, because updaters have to stay pure (see the append below).
  const projectRef = useRef<Project | null>(null)
  projectRef.current = project

  // The turn in flight, for the same reason: read by handlers that must not be
  // rebuilt on every streamed token.
  const streamingRef = useRef<{ turnId: string; text: string; by: ProviderName } | null>(null)
  streamingRef.current = streaming

  /**
   * Turns whose replies are no longer wanted — abandoned by clearing the
   * conversation while one was in flight. Main aborts them, but that is a round
   * trip away and the reply may already be on its way here.
   */
  const abandoned = useRef<Set<string>>(new Set())

  // A reply arriving holds attention; otherwise the conversation steps aside.
  const { awake: chatAwake, wake: wakeChat } = useChatAttention(streaming !== null)

  const canvasRef = useRef<HTMLDivElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const transcriptRef = useRef<HTMLDivElement>(null)

  /**
   * Measured on demand rather than observed continuously: the chat moves during
   * its dock transition, and a rect read at the moment of placement is always
   * correct where a cached one is not.
   */
  const measure = useCallback((): { viewport: Size; reserved: Rect[] } => {
    const canvas = canvasRef.current
    if (canvas === null) return { viewport: { w: 0, h: 0 }, reserved: [] }
    const base = canvas.getBoundingClientRect()

    const reserved: Rect[] = []
    for (const ref of [chatRef, transcriptRef]) {
      const element = ref.current
      if (element === null) continue
      const rect = element.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      reserved.push({
        x: rect.left - base.left,
        y: rect.top - base.top,
        w: rect.width,
        h: rect.height,
      })
    }
    return { viewport: { w: base.width, h: base.height }, reserved }
  }, [])

  /**
   * Re-scan the panels directory. Cheap, and the only way the dock learns about
   * a panel this window did not create — one the agent made, or one that arrived
   * with someone else's commit.
   *
   * Reads the project through the ref because the listeners that call it are
   * subscribed once and must not close over a stale one.
   */
  const refreshCatalog = useCallback(() => {
    const open = projectRef.current
    if (open === null) return
    void window.layers.panels.list(open.path).then((entries) => {
      // A scan that lands after you switched projects must not repopulate the
      // dock with the previous one's panels.
      if (projectRef.current?.path === open.path) setCatalog(entries)
    })
  }, [])

  /**
   * Re-read the project's documents. Same bargain as `refreshCatalog`: a scan
   * cannot drift from the directory, where a patch eventually would — and the
   * rail has to show a file that arrived by `git pull` as readily as one dropped.
   */
  const refreshDocuments = useCallback(() => {
    const open = projectRef.current
    if (open === null) return
    void window.layers.documents.list(open.path).then((tree) => {
      if (projectRef.current?.path === open.path) setDocuments(tree)
    })
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.layers.projects
      .lastOpened()
      .then((last) => {
        if (!cancelled) setProject(last)
      })
      .finally(() => {
        if (!cancelled) setRestoring(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Conversation and layout both live in the project, so opening restores both.
  useEffect(() => {
    if (project === null) {
      setMessages([])
      setPanels([])
      setClosed([])
      setCatalog([])
      setDocuments(EMPTY_TREE)
      setWiring(EMPTY_WIRING)
      setDocumentOf({})
      recency.current = []
      return
    }
    let cancelled = false
    // The protocol handler serves panels from the open project, so it has to
    // know which one before any frame is allowed to mount.
    void window.layers.panels.setProject(project.path)
    void Promise.all([
      window.layers.conversation.load(project.path),
      window.layers.layout.load(project.path),
      window.layers.documents.wiring(project.path),
    ]).then(([history, layout, graph]) => {
      if (cancelled) return
      setMessages(history)
      setPanels(layout.panels)
      setClosed(layout.closed)
      setWiring(graph)
    })
    refreshCatalog()
    // Arms the root watcher for this project, so `onChanged` starts firing. The
    // panel watcher cannot serve here — it watches `.layers/panels` and reports
    // panel ids, which is the other half of §9's rule.
    void window.layers.documents.watch(project.path)
    refreshDocuments()
    return () => {
      cancelled = true
    }
  }, [project, refreshCatalog, refreshDocuments])

  useEffect(() => {
    return window.layers.documents.onChanged(refreshDocuments)
  }, [refreshDocuments])

  /**
   * Restore which document each open panel was showing.
   *
   * Read from each panel's own state rather than from a list of our own, so a
   * panel that was deleted, or arrived from a colleague's commit without ever
   * having been opened here, simply has nothing to restore. Keyed on the open set
   * so reopening a panel picks its document back up.
   */
  useEffect(() => {
    let cancelled = false
    for (const panel of panels) {
      void window.layers.panels.getState(panel.id).then((state) => {
        const remembered = state[DOCUMENT_STATE_KEY]
        if (cancelled || typeof remembered !== 'string') return
        setDocumentOf((current) =>
          current[panel.id] === remembered ? current : { ...current, [panel.id]: remembered },
        )
      })
    }
    return () => {
      cancelled = true
    }
  }, [panels])

  // Staged paths are relative to the project they were dropped into, so they
  // cannot survive a switch. Keyed on the path alone: this must not fire when the
  // same project merely reloads, or a switch would quietly eat a staged file.
  useEffect(() => {
    setStaged([])
  }, [project?.path])

  // Persist arrangement, debounced so a drag is one write rather than dozens.
  useEffect(() => {
    if (project === null || restoring) return
    const timer = setTimeout(() => {
      void window.layers.layout.save(project.path, {
        schemaVersion: LAYOUT_SCHEMA_VERSION,
        panels,
        closed,
      })
    }, SAVE_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [panels, closed, project, restoring])

  // A shrinking window re-flows what the engine placed and merely clamps what
  // you placed: your arrangement is not the engine's to rearrange.
  useEffect(() => {
    function onResize(): void {
      const { viewport, reserved } = measure()
      setPanels((current) => reflow(current, reserved, viewport))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [measure])

  // The preference as it stands, once, at startup. After this the shell learns
  // it from the two things that can change it: the settings dialog, and a turn
  // reporting who actually ran.
  useEffect(() => {
    void window.layers.settings.get().then((settings) => setProvider(settings.agent.provider))
  }, [])

  useEffect(() => {
    return window.layers.agent.onEvent((event: AgentEvent) => {
      // A stray bubble arriving in the conversation you just started is exactly
      // what starting it was meant to prevent — and it would be persisted, too.
      if (abandoned.current.has(event.turnId)) {
        if (event.type === 'done' || event.type === 'error') abandoned.current.delete(event.turnId)
        return
      }

      if (event.type === 'started') {
        setStreaming({ turnId: event.turnId, text: '', by: event.provider })
        // The turn is the authority on this, not the preference we last read:
        // `LAYERS_PROVIDER` overrides the setting, so the only way to be sure
        // who is answering is to be told by the thing that answered.
        setProvider(event.provider)
        return
      }
      if (event.type === 'text') {
        setStreaming((current) =>
          current === null || current.turnId !== event.turnId
            ? current
            : { ...current, text: current.text + event.delta },
        )
        return
      }

      /**
       * An act, not a reply (DESIGN §20): the agent wrote a line to memory. It
       * lands in the conversation where it happened, beside the turn that did
       * it, and leaves the reply in flight alone — a note mid-turn must not
       * clear what is still streaming.
       */
      if (event.type === 'note') {
        const note: StoredMessage = {
          id: crypto.randomUUID(),
          role: 'event',
          text: event.text,
          at: new Date().toISOString(),
        }
        setMessages((previous) => [...previous, note])
        const project = projectRef.current
        if (project !== null) void window.layers.conversation.append(project.path, note)
        return
      }

      setStreaming(null)

      const text = event.type === 'done' ? event.text.trim() : `⚠ ${event.message}`
      // An empty reply (an immediate cancel) is not worth a transcript entry.
      if (event.type === 'done' && text === '') return

      const message: StoredMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        text,
        at: new Date().toISOString(),
        by: event.provider,
      }
      setMessages((previous) => [...previous, message])
      const open = projectRef.current
      if (open !== null) void window.layers.conversation.append(open.path, message)
    })
  }, [])

  // One trigger for every author: a hand edit and an agent checkpoint take the
  // identical path to the screen (DESIGN §12).
  useEffect(() => {
    return window.layers.panels.onChanged((id) => {
      setVersions((current) => ({ ...current, [id]: (current[id] ?? 0) + 1 }))
      setRevising((current) => (current[id] === true ? { ...current, [id]: false } : current))
      // The manifest is part of what changed, and the icon lives in it — so a
      // build declaring one resolves the dock's placeholder into the real glyph.
      refreshCatalog()
    })
  }, [refreshCatalog])

  /**
   * Re-read on every reload: the manifest is part of what a version *is*, so a
   * panel whose contract changed must not keep rendering the old controls.
   *
   * Read for every panel on disk rather than only the open ones, because routing
   * needs it: a panel that declares it opens `.csv` is a candidate whether or not
   * it happens to be on the canvas, and the point of routing is that it opens.
   */
  useEffect(() => {
    let cancelled = false
    for (const panel of catalog) {
      void window.layers.panels.manifest(panel.id).then((manifest) => {
        if (!cancelled) setManifests((current) => ({ ...current, [panel.id]: manifest }))
      })
    }
    return () => {
      cancelled = true
    }
  }, [catalog, versions])

  /**
   * Derived from the steps rather than tracked separately: the builder's last
   * step says whether it finished, which is true for a first build and a
   * revision alike. `revising` only covers the gap before the first step lands.
   */
  const isBuilding = useCallback(
    (id: string): boolean => {
      const steps = buildSteps[id] ?? []
      const last = steps[steps.length - 1]
      if (last === undefined) return revising[id] === true
      return last.kind !== 'done' && last.kind !== 'error'
    },
    [buildSteps, revising],
  )

  const handleStatus = useCallback((id: string, next: PanelStatus) => {
    setStatus((current) => (current[id] === next ? current : { ...current, [id]: next }))
  }, [])

  const openIds = useMemo(() => new Set(panels.map((panel) => panel.id)), [panels])

  /**
   * Two signals, because they cover different gaps. `isBuilding` reads the live
   * step stream, which is the only thing that knows about a *revision* of an
   * already-built panel. `built` reads the file on disk, which is the only thing
   * that survives a restart mid-build.
   */
  const buildingIds = useMemo(
    () => new Set(catalog.filter((p) => !p.built || isBuilding(p.id)).map((p) => p.id)),
    [catalog, isBuilding],
  )

  const docked = messages.length > 0 || panels.length > 0

  // The chat moves when it docks, which changes what space is reserved. Re-flow
  // once the transition has settled so auto-placed panels reflect where the chat
  // actually ended up rather than where it was when they were placed.
  useEffect(() => {
    if (!docked) return
    const timer = setTimeout(() => {
      const { viewport, reserved } = measure()
      setPanels((current) => reflow(current, reserved, viewport))
    }, DOCK_TRANSITION_MS + 60)
    return () => clearTimeout(timer)
  }, [docked, measure])

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o' && project !== null) {
        event.preventDefault()
        setProject(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [project])

  /** Place an existing panel directory on the canvas. */
  const placePanel = useCallback(
    (created: PanelDescriptor) => {
      setPanels((current) => {
        if (current.some((panel) => panel.id === created.id)) return current
        const { viewport, reserved } = measure()
        const spot = place(current, reserved, DEFAULT_HINTS, viewport)
        return [
          ...current,
          {
            id: created.id,
            title: created.title,
            ...spot,
            prefW: DEFAULT_HINTS.prefW,
            prefH: DEFAULT_HINTS.prefH,
            pinned: false,
          },
        ]
      })
      // It is no longer closed, whatever it was before.
      setClosed((current) => current.filter((panel) => panel.id !== created.id))
    },
    [measure],
  )

  // The agent creates the directory itself, so the workspace only has to place
  // what appeared. Same engine, same rules as a hand-made panel.
  useEffect(() => {
    return window.layers.panels.onCreated((created) => {
      placePanel(created)
      refreshCatalog()
    })
  }, [placePanel, refreshCatalog])

  // A build narrates itself while it runs, so a slow generation and a stuck one
  // stop looking identical. Kept per panel and replaced by the next build — this
  // is a live view of the work, not the transcript.
  useEffect(() => {
    return window.layers.panels.onProgress(({ id, step }) => {
      setBuildSteps((current) => ({
        ...current,
        [id]: step.kind === 'start' ? [step] : [...(current[id] ?? []), step],
      }))
    })
  }, [])

  // An agent call lands on the same bus as a click on the control, so the two
  // reach the panel's handler by one path (DESIGN §3). Main has already checked
  // the action against the manifest — this only routes it.
  useEffect(() => {
    return window.layers.panels.onInvoke(({ id, name, args, call }) => {
      invokePanelAction(id, name, args, call)
    })
  }, [])

  const spawnPanel = useCallback(
    async (projectPath: string, title: string) => {
      // A panel is a directory, so nothing exists until that does.
      placePanel(await window.layers.panels.create(projectPath, title))
    },
    [placePanel],
  )

  /**
   * End this conversation and begin another.
   *
   * Panels, layouts and per-panel transcripts are deliberately untouched: the
   * conversation is the session, the panels are the work, and clearing the first
   * must not throw away the second. What carries across is the digest — the
   * project context every session is given (DESIGN §6) — so a fresh thread still
   * knows what the workspace is for.
   */
  const handleStartNew = useCallback(() => {
    const open = projectRef.current
    if (open === null) return
    // Main aborts the turn in flight as part of forgetting the session; this is
    // the near side of that, for whatever is already in the pipe.
    const inFlight = streamingRef.current
    if (inFlight !== null) abandoned.current.add(inFlight.turnId)
    setStreaming(null)
    setMessages([])
    setStaged([])
    setTalkingTo(null)
    void window.layers.conversation.startNew(open.path)
    wakeChat()
  }, [wakeChat])

  /**
   * Delete everything Layers wrote and keep the project.
   *
   * The workspace is reset from what main reports rather than reloaded: there is
   * nothing left to load, and `setProject` re-points the protocol handler and
   * re-arms the file watcher at the newly recreated directories.
   */
  const handleDeleteData = useCallback(async () => {
    const open = projectRef.current
    if (open === null) return
    const inFlight = streamingRef.current
    if (inFlight !== null) abandoned.current.add(inFlight.turnId)
    await window.layers.projects.reset(open.path)

    setStreaming(null)
    setMessages([])
    setStaged([])
    setPanels([])
    setClosed([])
    setCatalog([])
    setTalkingTo(null)
    setPanelThread([])
    setManifests({})
    setWiring(EMPTY_WIRING)
    setDocumentOf({})
    setBuildSteps({})
    setStatus({})
    setRevising({})
    // Frames are gone with the panels above; bumping versions would only tell
    // absent iframes to reload. The watcher, though, was watching a directory
    // that has been replaced.
    await window.layers.panels.setProject(open.path)
    setSettingsOpen(false)
  }, [])

  const handleSend = useCallback(
    (text: string) => {
      if (project === null) return

      if (SETTINGS_COMMAND.test(text)) {
        setSettingsOpen(true)
        return
      }

      if (NEW_COMMAND.test(text)) {
        handleStartNew()
        return
      }

      const command = PANEL_COMMAND.exec(text)
      if (command !== null) {
        const given = (command[1] ?? '').trim()
        void spawnPanel(project.path, given === '' ? 'Untitled panel' : given)
        return
      }

      // Commands are consumed above, so anything staged is still staged: a
      // `/panel` typed while a file waits is a detour, not the message about it.
      const body = withAttachments(text, staged)
      if (body === '') return

      const message: StoredMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        text: body,
        at: new Date().toISOString(),
      }
      setMessages((previous) => [...previous, message])
      void window.layers.conversation.append(project.path, message)
      void window.layers.agent.send(project.path, body)
      setStaged([])
      // Sending is the other deliberate act that brings the conversation back.
      wakeChat()
    },
    [handleStartNew, project, spawnPanel, staged, wakeChat],
  )

  /**
   * Files that have arrived are copied into the project and *staged* on the
   * composer — they do not send.
   *
   * A file almost always arrives with something to say about it: which column
   * matters, what to plot, what it is for. Sending on arrival spent the turn
   * before you could say any of it, so the first thing the agent did was guess,
   * and the useful instruction came second — after a panel had already been built
   * against the guess. Staging costs one keystroke and buys the intent.
   *
   * The copy still happens now rather than at send: putting a file into a project
   * means "put this here", which is true whether or not a message follows.
   */
  const stage = useCallback(
    (attached: readonly AttachedFile[]) => {
      if (attached.length === 0) return
      // Plain append needs no de-duplication: attachment never reuses a name, so
      // adding the same file twice yields `data.csv` and `data-2.csv`.
      setStaged((previous) => [...previous, ...attached])
      // Brings the conversation back if it had faded, so the chips are visible.
      wakeChat()
    },
    [wakeChat],
  )

  const handleDrop = useCallback(
    async (dropped: File[]) => {
      const open = projectRef.current
      if (open === null) return

      const paths = dropped.map((file) => window.layers.files.pathFor(file)).filter((p) => p !== '')
      if (paths.length === 0) return

      stage(await window.layers.files.attach(open.path, paths))
    },
    [stage],
  )

  /**
   * The other way in. Dropping only works for a file already on screen, and the
   * one you want is usually somewhere you have to go and look for.
   */
  const handlePick = useCallback(async () => {
    const open = projectRef.current
    if (open === null) return
    stage(await window.layers.files.pick(open.path))
  }, [stage])

  const handleUnstage = useCallback((relativePath: string) => {
    // Only unstages. The file stays in the project — it was copied there on
    // drop, and quietly deleting from someone's folder is not an undo.
    setStaged((previous) => previous.filter((file) => file.relativePath !== relativePath))
  }, [])

  const { dragging } = useFileDrop((files) => {
    handleDrop(files).catch(reportAttachFailure)
  })

  // The panel's own build conversation, reloaded whenever it rebuilds. Both
  // halves of it: what was said, and what the builder did on the way.
  useEffect(() => {
    const open = projectRef.current
    if (open === null || talkingTo === null) {
      setPanelThread([])
      setRecordedSteps([])
      return
    }
    let cancelled = false
    void window.layers.panels.transcript(open.path, talkingTo).then((thread) => {
      if (!cancelled) setPanelThread(thread)
    })
    void window.layers.panels.buildSteps(open.path, talkingTo).then((steps) => {
      if (!cancelled) setRecordedSteps(steps)
    })
    return () => {
      cancelled = true
    }
  }, [talkingTo, versions])

  /**
   * The steps to show for the panel being talked to.
   *
   * A reload empties the live stream but not the file, so the two are joined
   * rather than chosen between. A live stream that contains its own `start` is
   * a build watched from the beginning and stands alone; one without it means
   * this window joined a build already in progress, and the earlier lines are
   * the ones on disk.
   */
  const shownSteps = useCallback(
    (id: string): readonly BuildStep[] => {
      const live = buildSteps[id] ?? []
      if (live.some((step) => step.kind === 'start')) return live
      if (id !== talkingTo) return live
      return live.length === 0 ? recordedSteps : [...recordedSteps, ...live]
    },
    [buildSteps, recordedSteps, talkingTo],
  )

  const handleRevise = useCallback((id: string, instruction: string) => {
    const open = projectRef.current
    if (open === null) return
    const message: StoredMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      text: instruction,
      at: new Date().toISOString(),
    }
    // Shown at once; the transcript on disk is reloaded when the build lands.
    setPanelThread((previous) => [...previous, message])
    setRevising((current) => ({ ...current, [id]: true }))
    void window.layers.panels.revise(open.path, id, instruction)
  }, [])

  /**
   * Deliberately does not wake the conversation. Talking to a panel happens in
   * the panel's own overlay, so the main conversation has no part in it —
   * reaching for Edit is a click on the canvas, and the canvas is exactly where
   * the conversation is meant to fade out of the way.
   */
  const handleTalk = useCallback((id: string) => {
    setTalkingTo((current) => (current === id ? null : id))
  }, [])

  const handleFrame = useCallback((next: PanelPlacement) => {
    setPanels((current) => current.map((panel) => (panel.id === next.id ? next : panel)))
  }, [])

  /**
   * Take a panel off the canvas, remembering where it was.
   *
   * Not a delete: the directory, its state, its transcript and its version
   * history all stay exactly where they are, and the dock keeps a way back. A
   * build in flight is deliberately not cancelled — closing says "not on my
   * canvas right now", not "stop working".
   */
  const handleClose = useCallback(
    (id: string) => {
      // Read outside the updater rather than inside one: a state updater has to
      // stay pure, so it is not the place to derive the other half of the move.
      const going = panels.find((panel) => panel.id === id)
      if (going === undefined) return
      setPanels((current) => current.filter((panel) => panel.id !== id))
      setClosed((current) => [...current.filter((panel) => panel.id !== id), going])
      // The composer was addressing a panel that is no longer on screen; leaving
      // it pointed there would send the next message somewhere invisible.
      setTalkingTo((current) => (current === id ? null : current))
    },
    [panels],
  )

  /**
   * Put a panel back. Restores the placement it was closed at when there is one,
   * merely clamped into the current window — a panel you positioned should come
   * back where you left it, even across a resize (DESIGN §7).
   *
   * Falls through to fresh placement for a panel that has no remembered spot:
   * one from a colleague's commit, or from a layout written before `closed`
   * existed.
   */
  const handleOpen = useCallback(
    (id: string) => {
      const entry = catalog.find((panel) => panel.id === id)
      const remembered = closed.find((panel) => panel.id === id)
      if (remembered === undefined) {
        placePanel({ id, title: entry?.title ?? id })
        return
      }
      const { viewport } = measure()
      setPanels((current) =>
        current.some((panel) => panel.id === id)
          ? current
          : [
              ...current,
              // The title on disk wins: it may have been renamed since.
              clampToViewport({ ...remembered, title: entry?.title ?? remembered.title }, viewport),
            ],
      )
      setClosed((current) => current.filter((panel) => panel.id !== id))
    },
    [catalog, closed, measure, placePanel],
  )

  /**
   * Show a document in a panel: put it on the canvas and hand it the input.
   *
   * The panel is *re-targeted* rather than reloaded — the input arrives through
   * `useInput`, so its scroll, selection and parsed data survive. Remembered in
   * the panel's own `state.json` so it comes back to the same document after a
   * restart, without that landing in a committed file.
   */
  const showDocumentIn = useCallback(
    (panelId: string, relativePath: string) => {
      handleOpen(panelId)
      setDocumentOf((current) => ({ ...current, [panelId]: relativePath }))
      void window.layers.panels.setState(panelId, { [DOCUMENT_STATE_KEY]: relativePath })
      recency.current = [panelId, ...recency.current.filter((id) => id !== panelId)]
    },
    [handleOpen],
  )

  /**
   * A double-click in the rail (DESIGN §14).
   *
   * An override wins, then a panel that declares the format, then nobody — and
   * "nobody" prefills the composer and *leaves it unsent*. That last step is the
   * point rather than a nicety: the turn it would start ends at a builder that
   * reads the file and writes code, so a double-click must not be enough to begin
   * one. It is also where you say what the file is *for*, which is the same
   * argument §9 makes for staging a dropped file instead of sending on arrival.
   */
  const openDocument = useCallback(
    (relativePath: string) => {
      const target = resolveDocument(
        wiring,
        Object.values(manifests),
        relativePath,
        recency.current,
      )
      if (target !== null) {
        showDocumentIn(target, relativePath)
        return
      }
      setPrefill({ text: `Open ${relativePath}`, at: Date.now() })
      // A prefilled draft in a faded composer is one nobody sees.
      wakeChat()
    },
    [manifests, showDocumentIn, wakeChat, wiring],
  )

  /**
   * "Open with…": the one gesture that persists a routing decision (§14).
   *
   * Written here and nowhere else. A plain double-click deliberately does not
   * write, so a builder's `*.csv` never quietly becomes your standing choice.
   */
  const openDocumentIn = useCallback(
    (relativePath: string, panelId: string) => {
      const open = projectRef.current
      showDocumentIn(panelId, relativePath)
      if (open !== null) {
        void window.layers.documents
          .bindDocument(open.path, relativePath, panelId)
          .then(setWiring)
          .catch(reportRoutingFailure)
      }
    },
    [showDocumentIn],
  )

  /**
   * What "Open with…" offers, panels that claim the format first.
   *
   * Every built panel is listed, not only the claimants: forcing a document into
   * a panel that never declared the format is a legitimate thing to want, and
   * choosing it from a menu is a deliberate act rather than a guess the shell
   * made.
   */
  const handlersFor = useCallback(
    (relativePath: string): readonly PanelCatalogEntry[] => {
      const built = catalog.filter((panel) => panel.built)
      const claims = (panel: PanelCatalogEntry): boolean => {
        const manifest = manifests[panel.id]
        return manifest !== undefined && accepts(manifest, relativePath)
      }
      return [...built.filter(claims), ...built.filter((panel) => !claims(panel))]
    },
    [catalog, manifests],
  )

  if (restoring || project === null) {
    return (
      <Workspace docked={false} above={null} panels={null} canvasRef={canvasRef} chatRef={chatRef}>
        {restoring ? null : <ProjectGate onOpen={setProject} />}
      </Workspace>
    )
  }

  return (
    <>
      <Workspace
        docked={docked || streaming !== null}
        above={
          <Conversation
            messages={messages}
            streaming={streaming}
            dimmed={!chatAwake}
            contentRef={transcriptRef}
          />
        }
        canvasRef={canvasRef}
        chatRef={chatRef}
        dock={
          <PanelDock
            panels={catalog}
            open={openIds}
            building={buildingIds}
            onOpen={handleOpen}
            onClose={handleClose}
          />
        }
        rail={
          <DocumentRail
            tree={documents}
            open={railOpen}
            onToggle={() => setRailOpen((current) => !current)}
            handlersFor={handlersFor}
            onOpen={openDocument}
            onOpenWith={openDocumentIn}
          />
        }
        panels={panels.map((frame) => (
          <Panel
            key={frame.id}
            frame={frame}
            status={status[frame.id] ?? 'loading'}
            actions={manifests[frame.id]?.actions ?? []}
            talking={talkingTo === frame.id}
            thread={talkingTo === frame.id ? panelThread : []}
            building={isBuilding(frame.id)}
            steps={shownSteps(frame.id)}
            provider={provider}
            onFrame={handleFrame}
            onClose={handleClose}
            onTalk={handleTalk}
            onRevise={handleRevise}
          >
            <PanelFrame
              id={frame.id}
              version={versions[frame.id] ?? 0}
              documentPath={documentOf[frame.id] ?? null}
              onStatus={handleStatus}
            />
          </Panel>
        ))}
      >
        <Chat
          project={project}
          busy={streaming !== null}
          attachments={staged}
          onUnstage={handleUnstage}
          onPick={() => {
            handlePick().catch(reportAttachFailure)
          }}
          onCancel={() => void window.layers.agent.cancel(project.path)}
          onSend={handleSend}
          prefill={prefill}
          canStartNew={messages.length > 0}
          onStartNew={handleStartNew}
          provider={provider}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      </Workspace>
      {/* After the workspace so it paints above panel frames, which are iframes
          and do not always respect stacking as politely as you would hope. */}
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-canvas/60">
          <div className="rounded-2xl border border-dashed border-border-strong bg-raised px-6 py-4 text-center text-sm">
            Drop to add to <span className="text-muted">{project.name}</span>
            {/* Says what happens next, because the previous behaviour was to
                send immediately and the habit is worth correcting explicitly. */}
            <div className="mt-0.5 text-xs text-muted">then say what you want done with it</div>
          </div>
        </div>
      )}
      {settingsOpen && (
        <Settings
          project={project}
          panelCount={catalog.length}
          messageCount={messages.length}
          onDeleteData={handleDeleteData}
          onAgentChange={setProvider}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </>
  )
}
