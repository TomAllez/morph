import { ipcMain, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { AGENT_CHANNELS, type AgentEvent } from '../shared/agent'
import { PANEL_CHANNELS } from '../shared/panel'
import { formatMemory, loadMemory } from './memory'
import { runTurn, type AgentActions } from './conversationAgent'
import type { AgentThread } from './providers'
import { submitTemplate } from './library'
import { briefText, buildPanel } from './panelBuilder'
import { listPanels } from './panelCatalog'
import { BUILDING_PLACEHOLDER, createPanel, panelCalls, panelDirectory } from './panelRuntime'
import { readSteps, readTranscript } from './panelTranscript'
import { loadLayout, workspacePaths } from './workspace'

/**
 * Which panels are on the canvas, read from the layout on disk.
 *
 * The renderer is the live authority and this file is a debounced snapshot of
 * it, which is close enough for the purpose: the agent needs to know that a
 * panel it is about to address has a frame at all. A window of a few hundred
 * milliseconds after a close is not what makes this correct or incorrect.
 */
async function openPanelIds(project: string): Promise<Set<string>> {
  const layout = await loadLayout(project)
  return new Set(layout.panels.map((frame) => frame.id))
}

/**
 * Session bookkeeping and IPC. Provider-agnostic on purpose: it holds threads
 * without knowing what is in one, and which backend produced it is settled in
 * `providers/` (DESIGN §11).
 */

/**
 * One conversation per project, resumed across turns.
 *
 * The value is whatever the provider handed back last time — a session id, a
 * message history — and is never inspected here. A thread from a provider the
 * user has since switched away from is ignored rather than migrated: the new
 * backend starts a new conversation, which is the honest outcome.
 */
const sessions = new Map<string, AgentThread>()

/** At most one turn in flight per project — a second send cancels the first. */
const inFlight = new Map<string, AbortController>()

/** Shared by first builds and revisions so both behave identically. */
async function startBuild(
  project: string,
  descriptor: { id: string; title: string },
  intent: string,
  getWindow: () => BrowserWindow | null,
  revision?: string,
): Promise<void> {
  // The one page every builder is given (§20). Absent is a normal state — a
  // project nobody has told anything simply gives the builder less.
  const memory = formatMemory(
    await loadMemory(workspacePaths.memory(project), workspacePaths.digest(project)),
  )

  await buildPanel({
    project,
    panelId: descriptor.id,
    panelDir: panelDirectory(project, descriptor.id),
    title: descriptor.title,
    intent,
    memory,
    onWritten: () => {
      getWindow()?.webContents.send(PANEL_CHANNELS.changed, descriptor.id)
    },
    onProgress: (step) => {
      getWindow()?.webContents.send(PANEL_CHANNELS.progress, { id: descriptor.id, step })
    },
    ...(revision === undefined ? {} : { revision }),
  })
}

export function registerAgentIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle(AGENT_CHANNELS.send, async (_event, project: unknown, prompt: unknown) => {
    if (typeof project !== 'string' || typeof prompt !== 'string') {
      throw new Error('project and prompt must be strings')
    }

    inFlight.get(project)?.abort()
    const controller = new AbortController()
    inFlight.set(project, controller)

    /**
     * The agent's one capability. The panel is created and shown *before* the
     * build starts, so you watch the tool being made where it will live rather
     * than waiting on a spinner in the chat (DESIGN §6).
     */
    const actions: AgentActions = {
      createPanel: async (title, brief) => {
        const descriptor = await createPanel(project, title, BUILDING_PLACEHOLDER)
        getWindow()?.webContents.send(PANEL_CHANNELS.created, descriptor)

        // Not awaited: the conversation continues while the panel fills in.
        // Caught explicitly — a bare `void` would turn a throw before the
        // builder's own try/catch into a silent unhandled rejection.
        void startBuild(project, descriptor, briefText(brief), getWindow).catch(
          (error: unknown) => {
            console.error(`[layers:build ${descriptor.id}] threw before starting:`, error)
          },
        )

        return { id: descriptor.id }
      },

      listPanels: async () =>
        listPanels(workspacePaths.panels(project), await openPanelIds(project)),

      submitTemplate: async (submission) => {
        const result = await submitTemplate(submission)
        // Reported verbatim either way. A curated library reviews before it
        // publishes, so "submitted" must never be reported as "available".
        return result.ok
          ? `Submitted "${submission.name}" to the library — status: ${result.status}.`
          : `Not submitted: ${result.error}`
      },

      /**
       * The containment rule from DESIGN §10: the manifest is the grant. An
       * action the panel did not declare is refused here, before anything
       * reaches the frame — so widening what the agent can do to a panel means
       * changing a file you can read, not persuading the agent.
       */
      callPanelAction: async (id, name, args) => {
        const panels = await listPanels(
          workspacePaths.panels(project),
          await openPanelIds(project),
        )
        const panel = panels.find((candidate) => candidate.id === id)
        if (panel === undefined) throw new Error(`No panel "${id}". Use list_panels.`)

        // A closed panel exists on disk but has no frame, so the call would post
        // into nothing. Said plainly rather than reported as success, which is
        // what happened before `open` was tracked — and the remedy is a person
        // reopening it from the dock, not something the agent can force.
        if (!panel.open) {
          throw new Error(
            `"${id}" is closed, so it cannot receive "${name}". Ask to reopen it from the dock first.`,
          )
        }

        const action = panel.actions.find((candidate) => candidate.name === name)
        if (action === undefined) {
          const declared = panel.actions.map((candidate) => candidate.name)
          throw new Error(
            declared.length === 0
              ? `"${id}" declares no actions, so there is nothing to call.`
              : `"${id}" does not declare "${name}". It declares: ${declared.join(', ')}.`,
          )
        }

        const window = getWindow()
        // A panel whose frame is closed has nothing to receive the call. Better
        // to say so than to post into the void and report success.
        if (window === null) throw new Error('The workspace window is not open.')

        /**
         * Waited on, rather than fired and forgotten (DESIGN §13).
         *
         * The old rule — an action mutates the panel and the result is on
         * screen — holds for a button and fails for an action whose purpose is
         * to answer something the agent cannot see. So the handler's return
         * value comes back along the same path, and an action that returns
         * nothing simply resolves empty.
         */
        const call = randomUUID()
        const answer = panelCalls.begin(call, `"${name}" on "${id}"`)
        window.webContents.send(PANEL_CHANNELS.invoke, { id, name, args, call })

        const value = await answer
        return value === '' ? `Called ${name} on ${id}.` : value
      },
    }

    const turnId = randomUUID()
    const emit = (event: AgentEvent): void => {
      getWindow()?.webContents.send(AGENT_CHANNELS.event, event)
    }

    // Not awaited: the renderer follows the turn through events, so the invoke
    // returns as soon as the turn is registered rather than at the end of it.
    void runTurn(
      {
        turnId,
        prompt,
        cwd: project,
        thread: sessions.get(project) ?? null,
        signal: controller.signal,
      },
      emit,
      actions,
    )
      .then(({ thread }) => {
        if (thread !== null) sessions.set(project, thread)
      })
      .finally(() => {
        if (inFlight.get(project) === controller) inFlight.delete(project)
      })

    return turnId
  })

  // Talking to one panel: the same builder, resumed, so it still knows what it
  // read and what it already tried (DESIGN §6).
  ipcMain.handle(PANEL_CHANNELS.revise, async (_event, project: unknown, id: unknown, instruction: unknown) => {
    if (typeof project !== 'string' || typeof id !== 'string' || typeof instruction !== 'string') {
      throw new Error('project, id and instruction must be strings')
    }
    void startBuild(project, { id, title: id }, instruction, getWindow, instruction).catch(
      (error: unknown) => {
        console.error(`[layers:build ${id}] revision threw:`, error)
      },
    )
  })

  ipcMain.handle(PANEL_CHANNELS.transcript, async (_event, project: unknown, id: unknown) => {
    if (typeof project !== 'string' || typeof id !== 'string') {
      throw new Error('project and id must be strings')
    }
    return readTranscript(panelDirectory(project, id))
  })

  /**
   * What the builder did, read back from disk. Separate from the transcript
   * because they answer different questions — what was said, and what was done
   * — and because only one of them is replaced by the next build.
   */
  ipcMain.handle(PANEL_CHANNELS.steps, async (_event, project: unknown, id: unknown) => {
    if (typeof project !== 'string' || typeof id !== 'string') {
      throw new Error('project and id must be strings')
    }
    return readSteps(panelDirectory(project, id))
  })

  ipcMain.handle(AGENT_CHANNELS.cancel, (_event, project: unknown) => {
    if (typeof project !== 'string') throw new Error('project must be a string')
    inFlight.get(project)?.abort()
  })
}

/** Forget a project's conversation, e.g. when it is closed. */
export function resetAgentSession(project: string): void {
  inFlight.get(project)?.abort()
  inFlight.delete(project)
  sessions.delete(project)
}
