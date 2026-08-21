import { parseManifest, withDeclaration } from '../src/main/panelManifest.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

// An agent will write this file mid-edit, so broken input must degrade, not throw.
check('garbage json yields an empty manifest', parseManifest('x', '{{{').actions, [])
check('non-object json yields an empty manifest', parseManifest('x', '"nope"').actions, [])
check('missing title falls back to the id', parseManifest('grid', '{}').title, 'grid')

// Absent `control` means render it; only explicit false opts out.
check(
  'action defaults to a button',
  parseManifest('x', '{"actions":[{"name":"refresh"}]}').actions,
  [{ name: 'refresh', title: 'refresh', control: { as: 'button' } }],
)
check(
  'control:false is agent-only',
  parseManifest('x', '{"actions":[{"name":"recompute","control":false}]}').actions[0]?.control,
  false,
)
check(
  'title defaults to the name',
  parseManifest('x', '{"actions":[{"name":"refresh","title":"Refresh now"}]}').actions[0]?.title,
  'Refresh now',
)

// A select needs something to set and something to choose from.
check(
  'valid select is kept',
  parseManifest(
    'x',
    '{"actions":[{"name":"group","control":{"as":"select","arg":"field","options":["a","b"]}}]}',
  ).actions[0]?.control,
  { as: 'select', arg: 'field', options: ['a', 'b'] },
)
check(
  'select without options is not a control, but stays invokable',
  parseManifest('x', '{"actions":[{"name":"group","control":{"as":"select","arg":"f"}}]}')
    .actions[0],
  { name: 'group', title: 'group', control: false },
)

// Malformed entries are dropped individually rather than failing the panel.
check(
  'nameless actions are dropped, siblings survive',
  parseManifest('x', '{"actions":[{"title":"no name"},{"name":"ok"}]}').actions.map((a) => a.name),
  ['ok'],
)
check(
  'duplicate names collapse, first wins',
  parseManifest('x', '{"actions":[{"name":"a","title":"one"},{"name":"a","title":"two"}]}').actions,
  [{ name: 'a', title: 'one', control: { as: 'button' } }],
)
check('actions not an array yields none', parseManifest('x', '{"actions":5}').actions, [])


/* ------------------------------------------------------- withDeclaration ------ */

// The builder owns `actions` and nothing else: a rewrite that dropped `origin`
// would destroy the one field that cannot be reconstructed later (DESIGN §8).
const existing = JSON.stringify({
  id: 'grid',
  title: 'Revenue',
  origin: { template: '3d-viewer', commit: 'a1b2c3d' },
  layout: { minW: 220 },
  actions: [{ name: 'stale' }],
})

check(
  'withDeclaration preserves every other field',
  Object.keys(JSON.parse(withDeclaration(existing, { actions: [] }))).sort(),
  ['actions', 'id', 'layout', 'origin', 'title'],
)
check(
  'withDeclaration keeps origin intact',
  JSON.parse(withDeclaration(existing, { actions: [] })).origin,
  { template: '3d-viewer', commit: 'a1b2c3d' },
)
check('withDeclaration replaces rather than merges', JSON.parse(withDeclaration(existing, { actions: [] })).actions, [])

// Written through the same reader the shell renders with, so nothing can be
// stored that parses here and not there.
check(
  'withDeclaration normalises a bare action',
  JSON.parse(withDeclaration('{}', { actions: [{ name: 'reset' }] })).actions,
  [{ name: 'reset', title: 'reset', control: { as: 'button' } }],
)
check(
  'withDeclaration drops an action with no name',
  JSON.parse(withDeclaration('{}', { actions: [{ title: 'Nameless' }, { name: 'ok' }] })).actions.length,
  1,
)
check(
  'withDeclaration demotes a select with no options to no control',
  JSON.parse(withDeclaration('{}', { actions: [{ name: 'sort', control: { as: 'select', arg: 'col' } }] }))
    .actions[0].control,
  false,
)
check(
  'withDeclaration survives an unreadable manifest',
  JSON.parse(withDeclaration('{{{ not json', { actions: [{ name: 'reset' }] })).actions.length,
  1,
)

/* ------------------------------------------------------ dependencies ------ */

// The dependency list is the reviewable record of a panel's supply chain, so
// nothing that is not a real npm name is allowed to sit in it.
check(
  'valid names are kept, invalid dropped',
  parseManifest('x', '{"dependencies":["three","../evil","--registry","@scope/pkg"]}').dependencies,
  ['three', '@scope/pkg'],
)
check(
  'duplicates collapse',
  parseManifest('x', '{"dependencies":["three","three"]}').dependencies,
  ['three'],
)
check('a manifest with none reads as none', parseManifest('x', '{}').dependencies, [])
check(
  'a non-array is not trusted',
  parseManifest('x', '{"dependencies":"three"}').dependencies,
  [],
)

// Actions and dependencies are written independently: a revision that touches
// only one must not erase the other.
const both = JSON.stringify({ actions: [{ name: 'reset' }], dependencies: ['three'] })
check(
  'writing only dependencies leaves actions alone',
  JSON.parse(withDeclaration(both, { dependencies: ['d3'] })).actions.length,
  1,
)
check(
  'writing only actions leaves dependencies alone',
  JSON.parse(withDeclaration(both, { actions: [] })).dependencies,
  ['three'],
)
check(
  'an invalid name cannot be written either',
  JSON.parse(withDeclaration('{}', { dependencies: ['three', 'not a package'] })).dependencies,
  ['three'],
)

/* -------------------------------------------------------------- icons ----- */

// The dock is how a closed panel is reopened, so a manifest that names no icon
// still has to draw as something.
check('a missing icon falls back to the default', parseManifest('x', '{}').icon, 'square-dashed')
check(
  'a declared icon is kept',
  parseManifest('x', '{"icon":"bar-chart-3"}').icon,
  'bar-chart-3',
)
// A model that picks the right icon and spells it lucide's other legitimate way
// has still picked the right icon.
check(
  'PascalCase is accepted',
  parseManifest('x', '{"icon":"BarChart3"}').icon,
  'bar-chart-3',
)
check('a two-word PascalCase name maps', parseManifest('x', '{"icon":"FileText"}').icon, 'file-text')
// Coerced rather than rejected: the same bargain as a malformed action.
check(
  'an off-vocabulary name degrades to the default',
  parseManifest('x', '{"icon":"chart-bar"}').icon,
  'square-dashed',
)
check('a non-string icon degrades too', parseManifest('x', '{"icon":42}').icon, 'square-dashed')

// The builder owns the icon, so a revision must be able to change it — but an
// omitted icon is "not declared this time", not "clear it".
check(
  'an icon can be rewritten',
  JSON.parse(withDeclaration('{"icon":"table"}', { icon: 'map' })).icon,
  'map',
)
check(
  'writing only actions leaves the icon alone',
  JSON.parse(withDeclaration('{"icon":"table"}', { actions: [] })).icon,
  'table',
)
check(
  'a bad icon is normalised on the way to disk, never written raw',
  JSON.parse(withDeclaration('{}', { icon: 'not-an-icon' })).icon,
  'square-dashed',
)

/* ----------------------------------------------------------- inputs ------ */

// A routing key, not a control: where a malformed action costs a button, an input
// that parses into "accepts nothing" costs the panel its claim on its own format
// — and the symptom is a double-click that silently builds a *second* panel for a
// file this one already opens (DESIGN §14).
const inputs = (json: string) => parseManifest('x', json).inputs

check('a declared document input is kept', inputs('{"inputs":[{"name":"document","type":"file","accepts":["*.csv"]}]}'), [
  { name: 'document', type: 'file', accepts: ['.csv'] },
])
// The builder will write all three spellings over time, and they mean one thing.
check(
  'star, bare and dotted extensions all normalise',
  inputs('{"inputs":[{"name":"document","type":"file","accepts":["*.csv","tsv",".JSON"]}]}')[0]?.accepts,
  ['.csv', '.tsv', '.json'],
)
check(
  'a duplicate extension collapses',
  inputs('{"inputs":[{"name":"document","type":"file","accepts":["*.csv",".csv"]}]}')[0]?.accepts,
  ['.csv'],
)
// A pattern naming a place is claiming a *location*, which is a far larger claim
// than "I can read CSV" — so it is not one this file will vouch for.
check('a path pattern is refused', inputs('{"inputs":[{"name":"document","type":"file","accepts":["src/**"]}]}'), [])
check('a bare star is refused', inputs('{"inputs":[{"name":"document","type":"file","accepts":["*"]}]}'), [])
check('a traversal is refused', inputs('{"inputs":[{"name":"document","type":"file","accepts":["../*.csv"]}]}'), [])
// An input that accepts nothing can never be routed to, so it is not an input.
check('an empty accepts drops the input', inputs('{"inputs":[{"name":"document","type":"file","accepts":[]}]}'), [])
check('a missing accepts drops the input', inputs('{"inputs":[{"name":"document","type":"file"}]}'), [])
// Only `file` is implemented. Coercing an unrecognised type into it would have
// the host route a document at an input declared to hold something else.
check('an unknown type drops the input', inputs('{"inputs":[{"name":"rows","type":"table","accepts":["*.csv"]}]}'), [])
check('a nameless input is dropped', inputs('{"inputs":[{"type":"file","accepts":["*.csv"]}]}'), [])
check('a non-array inputs yields none', inputs('{"inputs":"document"}'), [])
check('an absent inputs yields none', inputs('{}'), [])
check(
  'duplicate names collapse, first wins',
  inputs('{"inputs":[{"name":"document","type":"file","accepts":["*.csv"]},{"name":"document","type":"file","accepts":["*.md"]}]}'),
  [{ name: 'document', type: 'file', accepts: ['.csv'] }],
)

// Normalised on the way out too, so what a curious user reads in manifest.json is
// exactly what the rail will route on — a declaration that reads wider on disk
// than it routes would be the worst of both.
check(
  'accepts is normalised on the way to disk',
  JSON.parse(withDeclaration('{}', { inputs: [{ name: 'document', type: 'file', accepts: ['*.CSV'] }] })).inputs,
  [{ name: 'document', type: 'file', accepts: ['.csv'] }],
)
// The builder owns `inputs` for the same reason it owns `actions`; it must not
// cost `origin`, which is the one field that cannot be reconstructed later.
check(
  'declaring inputs does not clear origin',
  JSON.parse(
    withDeclaration('{"origin":{"template":"csv-table","version":"v7"}}', {
      inputs: [{ name: 'document', type: 'file', accepts: ['*.csv'] }],
    }),
  ).origin.template,
  'csv-table',
)

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
