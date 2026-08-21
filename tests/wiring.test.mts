import { bindDocument, loadWiring, parseWiring } from '../src/main/wiring.ts'
import { accepts, extensionOf, resolveDocument } from '../src/shared/wiring.ts'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PanelManifest } from '../src/shared/panel.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

/* -------------------------------------------------------------- fixtures -- */

const panel = (id: string, ...extensions: string[]): PanelManifest => ({
  id,
  title: id,
  icon: 'table',
  actions: [],
  inputs:
    extensions.length === 0
      ? []
      : [{ name: 'document', type: 'file', accepts: extensions }],
  dependencies: [],
  permissions: { net: [], embed: [], browse: false },
})

const grid = panel('grid', '.csv')
const sheet = panel('sheet', '.csv', '.tsv')
const notes = panel('notes', '.md')
/** Built before `inputs` existed, or simply built for one file. */
const legacy = panel('legacy')

/* ------------------------------------------------------- the routing key -- */

check('an extension is lowercased and dot-led', extensionOf('Revenue.CSV'), '.csv')
check('a nested path uses only the basename', extensionOf('data/2024/q1.tsv'), '.tsv')
// A leading dot is a hidden file, not an extension — so `.gitignore` has none
// rather than having `.gitignore` as one.
check('a dotfile has no extension', extensionOf('.gitignore'), '')
check('a file with no dot has no extension', extensionOf('Makefile'), '')

check('a panel claiming the format accepts it', accepts(grid, 'revenue.csv'), true)
check('and is case-insensitive about it', accepts(grid, 'REVENUE.CSV'), true)
check('a panel not claiming it does not', accepts(notes, 'revenue.csv'), false)
// The migration case: every panel that exists today declares no inputs, so none
// of them claim anything and a double-click falls through to the ask.
check('a panel with no inputs claims nothing', accepts(legacy, 'revenue.csv'), false)

/* -------------------------------------------------------- resolution order -- */

{
  const empty = { documents: {} }

  check(
    'a declared format resolves',
    resolveDocument(empty, [notes, grid], 'revenue.csv'),
    'grid',
  )
  // Case (iii): null is not a failure, it is the shell's cue to prefill an
  // unsent ask — which is the confirmation gate before a builder reads the file.
  check(
    'an unclaimed format resolves to nobody',
    resolveDocument(empty, [notes, grid], 'model.stl'),
    null,
  )
  check(
    'a project of legacy panels resolves to nobody',
    resolveDocument(empty, [legacy], 'revenue.csv'),
    null,
  )

  // Someone said so, so it wins over any declaration.
  check(
    'an override beats a declared format',
    resolveDocument({ documents: { 'revenue.csv': 'notes' } }, [notes, grid], 'revenue.csv'),
    'notes',
  )
  // An override may name a panel that has since been deleted, or one that
  // arrived in a colleague's commit and was never here. A dangling entry is a
  // stale decision, not a veto on every other route.
  check(
    'an override naming a panel that is gone falls through',
    resolveDocument({ documents: { 'revenue.csv': 'deleted' } }, [grid], 'revenue.csv'),
    'grid',
  )
  check(
    'an override is scoped to its own document',
    resolveDocument({ documents: { 'other.csv': 'notes' } }, [notes, grid], 'revenue.csv'),
    'grid',
  )

  // `*.csv` against `*.csv` is a tie by construction, so there is no principled
  // answer — most-recently-used is the honest fallback, as it is in an OS.
  check(
    'two claimants tie-break on recency',
    resolveDocument(empty, [grid, sheet], 'revenue.csv', ['sheet']),
    'sheet',
  )
  // A route that changes between two identical clicks is worse than one that is
  // merely arbitrary, so an untouched tie is settled deterministically.
  check(
    'an untouched tie is stable',
    resolveDocument(empty, [sheet, grid], 'revenue.csv'),
    'grid',
  )
}

/* ------------------------------------------------------------- the file -- */

// Written by an agent mid-edit like every other file here, so broken input has
// to degrade rather than throw — one lost override beats losing all of them.
check('garbage json yields no overrides', parseWiring('{oh no'), { documents: {} })
check('a bare array yields no overrides', parseWiring('[]'), { documents: {} })
check('a missing documents key yields no overrides', parseWiring('{"bindings":[]}'), { documents: {} })
check(
  'a well-formed override is kept',
  parseWiring('{"documents":{"a.csv":"grid"}}'),
  { documents: { 'a.csv': 'grid' } },
)
// The same containment rule `panelFiles.ts` enforces on the read itself, applied
// before the path can be routed: a document outside the project is not this
// project's document, whatever the file says.
check(
  'an absolute path is refused',
  parseWiring('{"documents":{"/etc/passwd":"grid","a.csv":"grid"}}'),
  { documents: { 'a.csv': 'grid' } },
)
check(
  'a path climbing out is refused',
  parseWiring('{"documents":{"../../x.csv":"grid"}}'),
  { documents: {} },
)
check('a non-string panel id is refused', parseWiring('{"documents":{"a.csv":7}}'), {
  documents: {},
})

{
  const file = join(await mkdtemp(join(tmpdir(), 'layers-wiring-')), 'wiring.json')

  // Absent is the normal state, not an error: most projects never override.
  check('an absent file is no overrides', await loadWiring(file), { documents: {} })

  await bindDocument(file, 'revenue.csv', 'grid')
  const second = await bindDocument(file, 'headcount.csv', 'sheet')
  check('binding accumulates rather than replacing', second, {
    documents: { 'revenue.csv': 'grid', 'headcount.csv': 'sheet' },
  })
  check('and is what comes back off disk', await loadWiring(file), second)

  const rebound = await bindDocument(file, 'revenue.csv', 'sheet')
  // "You can change which panel opens which documents" — the override is the
  // change, so re-binding has to overwrite rather than accumulate.
  check('re-binding one document replaces just that one', rebound.documents['revenue.csv'], 'sheet')
  check('and leaves the others alone', rebound.documents['headcount.csv'], 'sheet')

  // It commits (DESIGN §9), so it has to be a file a person can read and diff.
  check('the file ends in a newline', (await readFile(file, 'utf8')).endsWith('\n'), true)
}

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
