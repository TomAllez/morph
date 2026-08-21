import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listPanels } from '../src/main/panelCatalog.ts'
import { ownerOf } from '../src/main/packages.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

const root = await mkdtemp(join(tmpdir(), 'layers-catalog-'))

async function panel(
  id: string,
  source: string,
  extra: { manifest?: object; state?: object } = {},
): Promise<void> {
  const dir = join(root, id)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'panel.jsx'), source, 'utf8')
  if (extra.manifest !== undefined) {
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(extra.manifest), 'utf8')
  }
  if (extra.state !== undefined) {
    await writeFile(join(dir, 'state.json'), JSON.stringify(extra.state), 'utf8')
  }
}

check('a missing directory is empty, not an error', await listPanels(join(root, 'nope')), [])

await panel('grid', 'export default function Panel() { return null }', {
  manifest: { title: 'Revenue', actions: [{ name: 'reset' }] },
  state: { sort: 'date' },
})

// What the shell writes to hold a panel's place while its builder works. The
// agent needs to know the difference: calling an action on this would do nothing.
await panel('pending', 'export default function Panel() { return "Building…" }')

// A directory with no source is not a panel — a half-created one, or something
// else that happens to live under panels/.
await mkdir(join(root, 'leftover'), { recursive: true })

// Ids are validated before any path is joined; the catalog applies the same rule.
await panel('Bad_Id', 'export default function Panel() { return null }')

const panels = await listPanels(root)

check('only real, well-named panels are listed', panels.map((p) => p.id), ['grid', 'pending'])
check('the manifest title is carried through', panels[0]?.title, 'Revenue')
check('declared actions come with it — the agent needs them to call anything', panels[0]?.actions, [
  { name: 'reset', title: 'reset', control: { as: 'button' } },
])
check('current state is included, so the agent can see before it acts', panels[0]?.state, {
  sort: 'date',
})
check('a written panel reads as built', panels[0]?.built, true)
check('a placeholder reads as not built', panels[1]?.built, false)
check('a panel with no manifest still lists, with no actions', panels[1]?.actions, [])

/* --------------------------------------------------------------- open ----- */

// Load-bearing for the agent: a closed panel exists on disk but has no frame, so
// an action call would land nowhere. Before this was tracked, `call_panel_action`
// reported success into the void.
check('with no open set, nothing is open', panels.map((p) => p.open), [false, false])

const withOpen = await listPanels(root, new Set(['grid']))
check(
  'only the placed panel reads as open',
  withOpen.map((p) => `${p.id}:${String(p.open)}`),
  ['grid:true', 'pending:false'],
)
// A layout naming a panel that is no longer on disk must not invent one.
check(
  'an open id with no directory adds nothing',
  (await listPanels(root, new Set(['grid', 'deleted-long-ago']))).length,
  withOpen.length,
)

// The dock draws this, so it has to survive a manifest that never mentioned one.
check('a panel with no manifest still has an icon', panels[1]?.icon, 'square-dashed')

/* ----------------------------------------------------------- ownerOf ------ */

// A specifier cannot be split by shape: `@scope/pkg/sub` and `pkg/sub/deep`
// look identical. It has to be matched against what is actually installed.
const store = ['three', '@scope/pkg', 'd3']

check('a bare name owns itself', ownerOf('three', store), 'three')
check(
  'a subpath belongs to its package',
  ownerOf('three/examples/jsm/controls/OrbitControls.js', store),
  'three',
)
check('a scoped package resolves', ownerOf('@scope/pkg/sub/deep.js', store), '@scope/pkg')
check('an uninstalled package owns nothing', ownerOf('lodash', store), null)
// Would be a real hazard: `threejs` must not be served three's bundle.
check('a prefix that is not a path boundary does not match', ownerOf('threejs', store), null)
check('longest match wins', ownerOf('@scope/pkg', ['@scope', '@scope/pkg']), '@scope/pkg')

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
