import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isValidPackageName } from '../src/main/packageName.ts'
import { parseManifest } from '../src/main/panelManifest.ts'
import { checkPanelSource } from '../src/main/panelTransform.ts'
import { readTemplate } from './libraryServer.mts'

/**
 * The review step: turn a held submission into a published template.
 *
 * `submit_template` proposes and stops — a submission lands in
 * `library/submissions/` and does not appear in search. This is what a curator
 * runs to accept one, and it is the whole of the quality bar: **whatever is
 * checked here is what the library guarantees.** Everything else is hope.
 *
 * So the checks are deliberately the ones a forker cannot recover from:
 *
 * - **It compiles.** Through the same `checkPanelSource` the builder writes
 *   with, so a template cannot fail to load for a reason no one saw. A template
 *   that does not compile is worse than no template — it costs a full build to
 *   discover and leaves nothing behind.
 * - **It was actually generalized.** Absolute paths from the submitter's machine
 *   are the one mechanical sign that promotion copied rather than generalized.
 * - **Its declarations are honest.** Actions go through the reader the shell
 *   uses, so a template cannot ship a control the forked panel would refuse to
 *   render.
 *
 * Accepting does not bump a version: a version is the hash of the content, so
 * publishing new content moves it by construction. Nothing to remember to do.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', 'library')
const TEMPLATES = join(ROOT, 'templates')
const SUBMISSIONS = join(ROOT, 'submissions')
/** Accepted submissions are moved aside, not deleted: what was proposed and what
 * was published are different things, and the difference is the review. */
const ACCEPTED = join(SUBMISSIONS, 'accepted')

/** Also the directory name, so strictness here is what keeps a submitted name
 * from reaching outside `templates/`. */
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** The submitter's machine, leaking through. Never right in a template. */
const MACHINE_PATH = /\/home\/[a-z0-9._-]+\/|\/Users\/[A-Za-z0-9._-]+\/|\b[A-Za-z]:\\/

export interface Submission {
  name?: unknown
  title?: unknown
  description?: unknown
  keywords?: unknown
  dependencies?: unknown
  actions?: unknown
  code?: unknown
  readme?: unknown
}

export interface Review {
  readonly refusals: readonly string[]
  readonly warnings: readonly string[]
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export async function review(submission: Submission): Promise<Review> {
  const refusals: string[] = []
  const warnings: string[] = []

  const name = text(submission.name)
  if (name === '') refusals.push('No name.')
  else if (!NAME.test(name)) refusals.push(`"${name}" is not a kebab-case name (a-z, 0-9, hyphens).`)

  if (text(submission.title) === '') refusals.push('No title.')
  if (text(submission.description) === '') {
    refusals.push('No description — search has nothing to match and no way to say what this is.')
  }

  const keywords = strings(submission.keywords)
  if (keywords.length === 0) {
    warnings.push('No keywords: findable only by words that happen to be in the title.')
  }

  const code = typeof submission.code === 'string' ? submission.code : ''
  const dependencies = strings(submission.dependencies)

  for (const dependency of dependencies) {
    if (!isValidPackageName(dependency)) refusals.push(`"${dependency}" is not a package name.`)
  }

  if (code.trim() === '') {
    refusals.push('No code.')
  } else {
    const compiled = await checkPanelSource(name === '' ? 'submission' : name, code, dependencies)
    if (!compiled.ok) refusals.push(`Does not compile: ${compiled.error}`)

    const leak = MACHINE_PATH.exec(code)
    if (leak !== null) {
      refusals.push(
        `Not generalized: the code contains a path from the submitter's machine ("${leak[0]}"). ` +
          'A template reads what it needs; it does not know where the author kept it.',
      )
    }
  }

  if (text(submission.readme) === '') {
    refusals.push('No README — a forker has no way to know when to reach for this or what it needs.')
  }

  // Through the reader the shell uses, so what is published is what will render.
  const declared = Array.isArray(submission.actions) ? submission.actions : []
  const parsed = parseManifest(name, JSON.stringify({ actions: declared }))
  if (declared.length > parsed.actions.length) {
    warnings.push(
      `${String(declared.length - parsed.actions.length)} action(s) were dropped as malformed.`,
    )
  }
  for (const action of parsed.actions) {
    if (action.control === false) {
      warnings.push(
        `"${action.name}" has no on-screen control — agent-only. ` +
          'A select with no options does this; fill them in if it was meant to be visible.',
      )
    }
  }

  return { refusals, warnings }
}

async function held(): Promise<string[]> {
  try {
    return (await readdir(SUBMISSIONS, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

async function publish(submission: Submission, file: string): Promise<void> {
  const name = text(submission.name)
  const dir = join(TEMPLATES, name)
  await mkdir(dir, { recursive: true })

  const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`
  await writeFile(
    join(dir, 'template.json'),
    json({
      title: text(submission.title),
      description: text(submission.description),
      keywords: strings(submission.keywords),
    }),
    'utf8',
  )
  await writeFile(
    join(dir, 'manifest.json'),
    json({
      dependencies: strings(submission.dependencies),
      actions: parseManifest(name, JSON.stringify({ actions: submission.actions ?? [] })).actions,
    }),
    'utf8',
  )
  await writeFile(join(dir, 'README.md'), `${text(submission.readme)}\n`, 'utf8')
  await writeFile(join(dir, 'panel.jsx'), typeof submission.code === 'string' ? submission.code : '', 'utf8')

  await mkdir(ACCEPTED, { recursive: true })
  await rename(join(SUBMISSIONS, file), join(ACCEPTED, file))
}

/* ------------------------------------------------------------------ main -- */

async function main(target: string | undefined): Promise<number> {
  const pending = await held()

  if (target === undefined) {
    if (pending.length === 0) {
      console.log('[accept] nothing held for review.')
      return 0
    }
    console.log(`[accept] ${String(pending.length)} held for review:`)
    for (const file of pending) console.log(`  ${file}`)
    console.log('\nReview one with: npm run library:accept <file>')
    return 0
  }

  // A bare name is a courtesy: `foo` finds `foo-1740000000000.json`.
  const file =
    pending.find((candidate) => candidate === target) ??
    pending.find((candidate) => candidate.startsWith(`${target}-`))

  if (file === undefined) {
    console.error(`[accept] no held submission matching "${target}".`)
    if (pending.length > 0) console.error(`Held: ${pending.join(', ')}`)
    return 1
  }

  const submission: Submission = JSON.parse(await readFile(join(SUBMISSIONS, file), 'utf8'))
  const name = text(submission.name)
  const { refusals, warnings } = await review(submission)

  console.log(`[accept] reviewing ${file}${name === '' ? '' : ` → ${name}`}`)
  for (const warning of warnings) console.log(`  warn    ${warning}`)
  for (const refusal of refusals) console.log(`  refuse  ${refusal}`)

  if (refusals.length > 0) {
    console.error('\n[accept] not published. Fix the submission, or ask the agent to resubmit.')
    return 1
  }

  // Replacing is the point — a version that fixes errors should reach the
  // library. But it is never silent: the curator sees which version is being
  // superseded, and the old one is what every existing fork still names as its
  // origin.
  const existing = await readTemplate(name)
  await publish(submission, file)
  const published = await readTemplate(name)

  console.log(
    existing === null
      ? `\n[accept] published ${name}@${published?.version ?? '?'} (new).`
      : `\n[accept] published ${name}@${published?.version ?? '?'}, superseding @${existing.version}.`,
  )
  console.log(`[accept] ${file} moved to submissions/accepted/.`)
  return 0
}

// Guarded so the review rules can be imported and tested without the CLI
// running, and without a stray argv publishing something.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv[2]))
}
