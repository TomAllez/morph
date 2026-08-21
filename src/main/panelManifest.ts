import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  PanelAction,
  PanelInput,
  PanelManifest,
  PanelPermissions,
} from '../shared/panel'
import { asPanelIcon, DEFAULT_PANEL_ICON } from '../shared/panelIcons.ts'
import { isValidPackageName } from './packageName.ts'
import { isValidHostPattern } from './panelReach.ts'

/**
 * Reading and validating `manifest.json` (DESIGN §3).
 *
 * Free of Electron imports so the parsing rules are testable without a window.
 *
 * Validation is forgiving on purpose: this file will routinely be written by an
 * agent mid-edit, so a malformed action is dropped rather than failing the whole
 * panel. Losing one button beats losing the panel.
 */

const EMPTY = (id: string): PanelManifest => ({
  id,
  title: id,
  icon: DEFAULT_PANEL_ICON,
  actions: [],
  inputs: [],
  dependencies: [],
  permissions: { net: [], embed: [], browse: false },
})

/**
 * A routing extension: dot-led, lowercase, no path and no glob beyond the bare
 * `*.ext` form the builder writes.
 *
 * `*.csv`, `.csv` and `csv` all normalise to `.csv` — the builder will write all
 * three over time and they mean the same thing. What is refused is anything that
 * names a *place* rather than a format: a panel declaring `src/**` would be
 * claiming a location, which is a much larger claim than "I can read CSV".
 */
export function asExtension(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().toLowerCase()
  const bare = trimmed.startsWith('*.') ? trimmed.slice(1) : trimmed
  const dotted = bare.startsWith('.') ? bare : `.${bare}`
  return /^\.[a-z0-9][a-z0-9.]{0,15}$/.test(dotted) ? dotted : null
}

/**
 * One declared input.
 *
 * Unlike a malformed action, a malformed input is *dropped whole* rather than
 * kept in a degraded form. A button that fails to render costs a button; an
 * input that parses into "accepts nothing" costs the panel its claim on its own
 * format — and the visible symptom is not an error but a double-click that falls
 * through and offers to build a second panel for a file this one already opens.
 * A silent duplicate is a much worse failure than a missing control.
 *
 * `type` is not defaulted for the same reason: only `file` is implemented, and
 * coercing an unrecognised type into it would have the host route a document at
 * an input that was declared to hold something else.
 */
function asInput(value: unknown): PanelInput | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>

  const name = raw['name']
  if (typeof name !== 'string' || name === '') return null
  if (raw['type'] !== 'file') return null

  const accepts = Array.isArray(raw['accepts'])
    ? [...new Set(raw['accepts'].map(asExtension).filter((ext): ext is string => ext !== null))]
    : []
  // An input that accepts nothing can never be routed to, so it is not an input.
  if (accepts.length === 0) return null

  return { name, type: 'file', accepts }
}

/**
 * The declared reach, normalised (DESIGN §4).
 *
 * Unlike an action, a malformed entry here is *dropped rather than tolerated*:
 * everywhere else in this file forgiveness costs a button, but a permission
 * parsed loosely costs a boundary. Anything that is not a plain hostname — a
 * scheme, a path, a bare `*` — is not a host this file will vouch for, so it
 * does not become one.
 */
function asPermissions(value: unknown): PanelPermissions {
  const read = (key: 'net' | 'embed'): readonly string[] => {
    if (typeof value !== 'object' || value === null) return []
    const raw = (value as Record<string, unknown>)[key]
    if (!Array.isArray(raw)) return []
    return [...new Set(raw.filter(isValidHostPattern).map((host) => host.toLowerCase()))]
  }
  // Only a literal `true` grants it. An absent, truthy-ish or misspelled value
  // is not a person deciding to hand a panel a browser.
  const browse =
    typeof value === 'object' && value !== null && (value as Record<string, unknown>)['browse'] === true

  return { net: read('net'), embed: read('embed'), browse }
}

function asAction(value: unknown): PanelAction | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>

  const name = raw['name']
  if (typeof name !== 'string' || name === '') return null
  const title = typeof raw['title'] === 'string' && raw['title'] !== '' ? raw['title'] : name

  // Absent means "render it"; only an explicit false opts out.
  const control = raw['control']
  if (control === false) return { name, title, control: false }

  if (typeof control === 'object' && control !== null) {
    const spec = control as Record<string, unknown>
    if (spec['as'] === 'select') {
      const arg = spec['arg']
      const options = spec['options']
      // A select without an argument to set, or without choices, is not a
      // control — but the action itself is still worth keeping as invokable.
      if (
        typeof arg === 'string' &&
        Array.isArray(options) &&
        options.every((option) => typeof option === 'string') &&
        options.length > 0
      ) {
        return { name, title, control: { as: 'select', arg, options } }
      }
      return { name, title, control: false }
    }
  }

  return { name, title, control: { as: 'button' } }
}

export function parseManifest(id: string, source: string): PanelManifest {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch {
    return EMPTY(id)
  }
  if (typeof raw !== 'object' || raw === null) return EMPTY(id)

  const record = raw as Record<string, unknown>
  const title = typeof record['title'] === 'string' && record['title'] !== '' ? record['title'] : id
  const actions = Array.isArray(record['actions'])
    ? record['actions'].map(asAction).filter((action): action is PanelAction => action !== null)
    : []

  // Duplicate names would make invocation ambiguous; first declaration wins.
  const seen = new Set<string>()
  const unique = actions.filter((action) => {
    if (seen.has(action.name)) return false
    seen.add(action.name)
    return true
  })

  // Duplicate input names would make routing ambiguous, the same way duplicate
  // action names make invocation ambiguous; first declaration wins there too.
  const declared = Array.isArray(record['inputs'])
    ? record['inputs'].map(asInput).filter((input): input is PanelInput => input !== null)
    : []
  const named = new Set<string>()
  const inputs = declared.filter((input) => {
    if (named.has(input.name)) return false
    named.add(input.name)
    return true
  })

  const dependencies = Array.isArray(record['dependencies'])
    ? record['dependencies'].filter(
        (name): name is string => typeof name === 'string' && isValidPackageName(name),
      )
    : []

  // Coerced rather than validated: an unrecognised name degrades to the default
  // glyph, which is the same bargain as a malformed action being dropped.
  return {
    id,
    title,
    icon: asPanelIcon(record['icon']),
    actions: unique,
    inputs,
    dependencies: [...new Set(dependencies)],
    permissions: asPermissions(record['permissions']),
  }
}

export async function readManifest(panelDir: string, id: string): Promise<PanelManifest> {
  try {
    return parseManifest(id, await readFile(join(panelDir, 'manifest.json'), 'utf8'))
  } catch {
    return EMPTY(id)
  }
}

/**
 * Replace the declared actions, leaving everything else in the manifest alone.
 *
 * The builder owns `actions` because it owns the handlers, `inputs` because only
 * the finished panel knows which formats it actually learned to read, and `icon`
 * because only the finished panel knows what it became; it does not own `id`,
 * `title`, `origin` or `layout`, and a whole-file rewrite would quietly drop them —
 * `origin` especially, which is the one field that cannot be reconstructed
 * later (DESIGN §8).
 */
export function withDeclaration(
  source: string,
  declaration: {
    actions?: readonly unknown[]
    inputs?: readonly unknown[]
    dependencies?: readonly string[]
    icon?: unknown
    origin?: unknown
    permissions?: unknown
  },
): string {
  let base: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(source)
    if (typeof parsed === 'object' && parsed !== null) base = parsed as Record<string, unknown>
  } catch {
    /* An unreadable manifest is replaced rather than allowed to block the panel. */
  }
  // Normalised through the same reader the shell uses, so what is written is
  // exactly what will be rendered — no manifest that parses here and not there.
  const next = { ...base }
  if (declaration.actions !== undefined) {
    next['actions'] = declaration.actions
      .map(asAction)
      .filter((action): action is PanelAction => action !== null)
  }
  // Normalised through the same reader the router uses, so a manifest that
  // claims `*.CSV` on disk resolves to the `.csv` the rail will look for — a
  // declaration that reads wider than it routes would be the worst of both.
  if (declaration.inputs !== undefined) {
    next['inputs'] = declaration.inputs
      .map(asInput)
      .filter((input): input is PanelInput => input !== null)
  }
  if (declaration.dependencies !== undefined) {
    next['dependencies'] = [...new Set(declaration.dependencies.filter(isValidPackageName))]
  }
  // Normalised on the way in, so what lands on disk is a name the shell can
  // resolve. Revisable, unlike `origin`: a panel that became a chart should be
  // able to stop looking like a table.
  if (declaration.icon !== undefined) {
    next['icon'] = asPanelIcon(declaration.icon)
  }
  // Normalised through the same reader that enforces it, so what a curious user
  // reads in manifest.json is exactly the reach the host will honour — a grant
  // that looks wider on disk than it is in effect would be the worst of both.
  if (declaration.permissions !== undefined) {
    next['permissions'] = asPermissions(declaration.permissions)
  }
  // Written once, at the fork. A later revision that re-declares actions must
  // not clear it: where a panel came from does not change when it is edited.
  if (declaration.origin !== undefined && base['origin'] == null) {
    next['origin'] = declaration.origin
  }
  return `${JSON.stringify(next, null, 2)}\n`
}

/**
 * Add one host to a panel's declared reach, leaving the rest of the manifest be.
 *
 * This is what "Allow always" writes. It is deliberately the same field the
 * builder declares rather than a parallel store of user-approved hosts: two
 * places recording what a panel may reach would eventually disagree, and the
 * manifest is the one a person can read, diff and revoke.
 */
export async function grantHost(
  panelDir: string,
  id: string,
  kind: 'net' | 'embed',
  host: string,
): Promise<void> {
  const { permissions } = await readManifest(panelDir, id)
  await writeDeclaration(panelDir, {
    permissions: { ...permissions, [kind]: [...permissions[kind], host] },
  })
}

export async function writeDeclaration(
  panelDir: string,
  declaration: {
    actions?: readonly unknown[]
    inputs?: readonly unknown[]
    dependencies?: readonly string[]
    icon?: unknown
    origin?: unknown
    permissions?: unknown
  },
): Promise<void> {
  const file = join(panelDir, 'manifest.json')
  let existing = ''
  try {
    existing = await readFile(file, 'utf8')
  } catch {
    /* First write. */
  }
  await writeFile(file, withDeclaration(existing, declaration), 'utf8')
}
