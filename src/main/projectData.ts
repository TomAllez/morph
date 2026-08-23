import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
// Extensioned, like the other modules a test imports directly: node's ESM
// resolver does not guess, even where the bundler would.
import { parseConversation } from './conversationLog.ts'
import { freeName } from './fileNaming.ts'

/**
 * Clearing what a project has accumulated: rotating the conversation out of the
 * way, and emptying the project of everything Layers wrote.
 *
 * Free of Electron imports so the rules — which decide what leaves someone's
 * disk — are testable directly. Every path arrives from the caller, so
 * `workspace.ts` remains the only module that knows the shape of `.layers/`.
 */

/** The paths these operations touch, supplied by `workspace.ts`. */
export interface ProjectData {
  readonly thread: string
  readonly archive: string
  readonly conversation: string
  readonly panels: string
  readonly layouts: string
  readonly digest: string
  /** The page the digest became (§20). Agent-written, and as project-scoped as the rest. */
  readonly memory: string
}

/**
 * A name that sorts chronologically and is legal everywhere: `:` is illegal on
 * Windows, and the milliseconds carry no meaning a person reading a directory
 * listing would want.
 */
export function archiveName(at: Date): string {
  return `${at.toISOString().replace(/\.\d+Z$/, 'Z').replaceAll(':', '-')}.jsonl`
}

export interface Rotated {
  /** Where the old thread went, or null when there was nothing to move. */
  readonly archived: string | null
  readonly messages: number
}

/**
 * Start a new conversation by moving the old thread aside.
 *
 * Renamed rather than truncated. "Clear the chat" is a statement about what you
 * are looking at, and answering it by destroying the record would be a much
 * larger promise than the one being made — the same reason every panel version
 * is kept (DESIGN §6). Archives live inside `conversation/`, which is already
 * gitignored, so this stays out of a team repo by construction.
 *
 * An absent or empty thread is already new: nothing is written, and the caller
 * gets `archived: null` rather than an error.
 */
export async function rotateConversation(data: ProjectData, at: Date): Promise<Rotated> {
  let raw: string
  try {
    raw = await readFile(data.thread, 'utf8')
  } catch {
    return { archived: null, messages: 0 }
  }
  if (raw.trim() === '') return { archived: null, messages: 0 }

  await mkdir(data.archive, { recursive: true })
  // `freeName` because two rotations inside one second are a keypress apart, and
  // the stamp only resolves to the second.
  const target = join(data.archive, await freeName(data.archive, archiveName(at)))
  await rename(data.thread, target)

  return { archived: target, messages: parseConversation(raw).length }
}

export interface Cleared {
  readonly panels: number
  readonly messages: number
  readonly archives: number
}

async function countDirectories(target: string): Promise<number> {
  try {
    return (await readdir(target, { withFileTypes: true })).filter((entry) =>
      entry.isDirectory(),
    ).length
  } catch {
    return 0
  }
}

async function countFiles(target: string): Promise<number> {
  try {
    return (await readdir(target, { withFileTypes: true })).filter((entry) => entry.isFile()).length
  } catch {
    return 0
  }
}

async function countMessages(thread: string): Promise<number> {
  try {
    return parseConversation(await readFile(thread, 'utf8')).length
  } catch {
    return 0
  }
}

/**
 * Empty the project of everything Layers wrote: panels and their transcripts,
 * versions and state, the conversation and its archives, layouts, and what the
 * agent remembered.
 *
 * What is deliberately *not* removed:
 *
 * - **The user's own files**, which live at the project root rather than inside
 *   `.layers/` (see `workspacePaths.files`). Layers cannot tell a CSV someone
 *   dropped in from the source tree it was pointed at, and deleting either would
 *   be reaching well past what this app authored.
 * - **`project.json` and `.gitignore`**, so what is left is still a project. The
 *   caller re-runs `scaffold` afterwards, which is idempotent and recreates the
 *   empty directories — one place builds the shape of a project, and it is not
 *   this one.
 *
 * Counted before deleting, so what the caller reports back is what actually
 * went rather than what the renderer last happened to know about.
 */
export async function clearProjectData(data: ProjectData): Promise<Cleared> {
  const cleared: Cleared = {
    panels: await countDirectories(data.panels),
    messages: await countMessages(data.thread),
    archives: await countFiles(data.archive),
  }

  // `force` so a project missing any of these is cleared rather than refused —
  // this has to work on a half-built tree, which is exactly when it is wanted.
  await rm(data.conversation, { recursive: true, force: true })
  await rm(data.panels, { recursive: true, force: true })
  await rm(data.layouts, { recursive: true, force: true })
  await rm(data.digest, { force: true })
  await rm(data.memory, { force: true })

  return cleared
}
