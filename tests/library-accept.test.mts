import { review, type Submission } from '../tools/accept.mts'

/**
 * The review rules are the library's quality bar — whatever passes here is what
 * a forker gets. Tested at the rule level rather than through the CLI so a bar
 * that quietly stops checking something fails loudly.
 */

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

const GOOD: Submission = {
  name: 'text-lines',
  title: 'Text lines',
  description: 'Read any text file and filter its lines.',
  keywords: ['text', 'log'],
  dependencies: [],
  actions: [{ name: 'clear_filter', title: 'Clear filter' }],
  code: "import { usePanelFile } from '@layers/panel'\nexport default function Panel() { return <div>{usePanelFile('x')}</div> }\n",
  readme: '# Text lines\n\nReach for it when a file is lines.\n',
}

const submission = (patch: Partial<Submission>): Submission => ({ ...GOOD, ...patch })

/** Whether any refusal mentions this word — the rule fired, whatever its wording. */
const refused = async (patch: Partial<Submission>, needle: string): Promise<boolean> => {
  const { refusals } = await review(submission(patch))
  return refusals.some((refusal) => refusal.toLowerCase().includes(needle.toLowerCase()))
}

const clean = await review(GOOD)
check('a well-formed submission is accepted', clean.refusals, [])
check('and warns about nothing', clean.warnings, [])

/* ------------------------------------------------------------ identity -- */

check('a missing name is refused', await refused({ name: '' }, 'no name'), true)
// The name is the directory, so this check is also the traversal defence.
check('a path in the name is refused', await refused({ name: '../../etc' }, 'kebab-case'), true)
check('capitals are refused', await refused({ name: 'TextLines' }, 'kebab-case'), true)
check('a missing title is refused', await refused({ title: '' }, 'no title'), true)
check(
  'a missing description is refused — search would have nothing to match',
  await refused({ description: '  ' }, 'no description'),
  true,
)
check(
  'a missing README is refused — a forker would not know what it needs',
  await refused({ readme: '' }, 'no readme'),
  true,
)

/* ------------------------------------------------------------- the code -- */

check('missing code is refused', await refused({ code: '\n ' }, 'no code'), true)
check(
  'code that does not compile is refused',
  await refused({ code: 'export default function Panel() { return <div> }' }, 'does not compile'),
  true,
)
check(
  'an import the panel never declared is refused',
  await refused(
    { code: "import x from 'canvas-confetti'\nexport default function Panel() { return <div/> }" },
    'not importable',
  ),
  true,
)
check(
  'the same import is fine once declared',
  (await review(submission({
    dependencies: ['canvas-confetti'],
    code: "import x from 'canvas-confetti'\nexport default function Panel() { return <div>{String(x)}</div> }",
  }))).refusals,
  [],
)
check(
  'a package name that is really a flag is refused',
  await refused({ dependencies: ['--registry=evil.example'] }, 'is not a package name'),
  true,
)

/* --------------------------------------------------- actually generalized -- */

// The one mechanical sign that promotion copied instead of generalizing.
for (const [label, path] of [
  ['a linux home path', '/home/someone/data.csv'],
  ['a mac home path', '/Users/Someone/data.csv'],
  ['a windows path', 'C:\\\\Users\\\\me\\\\data.csv'],
] as const) {
  check(
    `${label} in the code is refused as not generalized`,
    await refused(
      { code: `export default function Panel() { return <div>${path}</div> }` },
      'not generalized',
    ),
    true,
  )
}
check(
  'a relative path is fine — that is a template reading what it needs',
  (await review(submission({
    code: "import { usePanelFile } from '@layers/panel'\nexport default function Panel() { return <div>{usePanelFile('data/report.csv')}</div> }",
  }))).refusals,
  [],
)

/* ------------------------------------------------------------- warnings -- */

const noKeywords = await review(submission({ keywords: [] }))
check('no keywords is a warning, not a refusal', noKeywords.refusals, [])
check(
  'and says so',
  noKeywords.warnings.some((warning) => warning.includes('keyword')),
  true,
)

// The csv-table wart: an empty select is not a control, and publishing it
// silently ships a dead button.
const deadSelect = await review(
  submission({
    actions: [{ name: 'sort_by', title: 'Sort', control: { as: 'select', arg: 'column', options: [] } }],
  }),
)
check('an empty select is not refused', deadSelect.refusals, [])
check(
  'but is warned about as agent-only',
  deadSelect.warnings.some((warning) => warning.includes('no on-screen control')),
  true,
)

const malformed = await review(submission({ actions: [{ bogus: true }, { name: 'ok' }] }))
check(
  'a dropped action is warned about rather than silently lost',
  malformed.warnings.some((warning) => warning.includes('dropped as malformed')),
  true,
)

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
