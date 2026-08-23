import { globToRegExp, insideProject, projectFileTools } from '../src/main/providers/projectFiles.ts'
import { defineTool, parameterSchema } from '../src/main/providers/tool.ts'
import { threadFor } from '../src/main/providers/types.ts'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

/* ------------------------------------------------- one declaration, two -- */

const greet = defineTool(
  'greet',
  'Say hello.',
  { name: z.string().describe('Who to greet.'), loud: z.boolean().optional() },
  async ({ name, loud }) => ({ text: loud === true ? `HELLO ${name}` : `hello ${name}` }),
)

// The same shape the MCP server is handed has to survive the trip to JSON
// Schema, or the two providers see different tools (I1).
check('the schema keeps the field descriptions', parameterSchema(greet), {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Who to greet.' },
    loud: { type: 'boolean' },
  },
  required: ['name'],
  additionalProperties: false,
})

check('a declared tool runs', (await greet.run({ name: 'ada' })).text, 'hello ada')

// A chat API hands back whatever JSON the model emitted, and an MCP server does
// not. Parsing here is what makes the two providers behave the same.
const wrong = await greet.run({ name: 42 })
check('bad arguments are refused, not passed through', wrong.isError, true)
check('and the refusal names the field', wrong.text.includes('name'), true)

/* ------------------------------------------------------------- threads -- */

check(
  'a thread from another provider is not resumed',
  threadFor('mistral', { provider: 'claude-code', sessionId: 'abc' }),
  null,
)
check('a thread from this one is', threadFor('claude-code', { provider: 'claude-code', sessionId: 'abc' }), {
  provider: 'claude-code',
  sessionId: 'abc',
})

/* ---------------------------------------------------------------- globs -- */

check('* stops at a separator', globToRegExp('*.csv').test('a/b.csv'), false)
check('** crosses one', globToRegExp('**/*.csv').test('a/b.csv'), true)
// The case an agent hits first: `**/` has to match zero directories too, or a
// file at the root is invisible to the pattern everyone types.
check('**/ also matches no directory at all', globToRegExp('**/*.csv').test('b.csv'), true)
check('a dot is literal', globToRegExp('*.csv').test('acsv'), false)

/* ------------------------------------------------------ the one door -- */

const root = await mkdtemp(join(tmpdir(), 'layers-provider-'))
await writeFile(join(root, 'revenue.csv'), 'month,amount\njan,10\nfeb,20\n', 'utf8')
await mkdir(join(root, 'notes'), { recursive: true })
await writeFile(join(root, 'notes', 'plan.md'), '# Plan\namount matters\n', 'utf8')
await mkdir(join(root, 'node_modules', 'junk'), { recursive: true })
await writeFile(join(root, 'node_modules', 'junk', 'index.js'), 'const amount = 1\n', 'utf8')

const tools = projectFileTools(root)
const byName = new Map(tools.map((tool) => [tool.name, tool]))
const read = byName.get('Read')!
const glob = byName.get('Glob')!
const grep = byName.get('Grep')!

check('the three are the three', [...byName.keys()], ['Read', 'Glob', 'Grep'])

const file = await read.run({ file_path: 'revenue.csv' })
check('a file comes back with line numbers', file.text.split('\n')[0], '1\tmonth,amount')

// Confinement is the mechanism, not a sentence in a prompt (DESIGN §11): the
// check is on the resolved path, so `..` cannot walk out of it.
const escape = await read.run({ file_path: '../../etc/passwd' })
check('a path outside the project is refused', escape.isError, true)
check('and says so rather than failing obscurely', escape.text.startsWith('Refused:'), true)
check(
  'an absolute path outside is refused too',
  (await read.run({ file_path: '/etc/hosts' })).isError,
  true,
)

// A missing file is an error the agent can act on, not a throw.
check('a missing file is a message', (await read.run({ file_path: 'nope.csv' })).isError, true)
check('a directory says to use Glob', (await read.run({ file_path: 'notes' })).text.includes('Glob'), true)

const found = await glob.run({ pattern: '**/*.md' })
check('glob finds a nested file', found.text, 'notes/plan.md')
check('glob reports nothing found rather than an empty string', (await glob.run({ pattern: '*.xyz' })).text, 'No files match *.xyz.')

const hits = await grep.run({ pattern: 'amount' })
const lines = hits.text.split('\n')
check('grep finds both real files', lines.length, 2)
// The same noise the rail and the builder's listing hide. A project pointed at
// a repo with node_modules in it would otherwise return mostly that.
check('and skips node_modules', hits.text.includes('node_modules'), false)
check('grep reports a bad expression rather than throwing', (await grep.run({ pattern: '[' })).isError, true)
check(
  'grep can be narrowed to one format',
  (await grep.run({ pattern: 'amount', glob: '*.md' })).text.startsWith('notes/plan.md:2:'),
  true,
)

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
