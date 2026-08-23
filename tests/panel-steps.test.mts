import { appendStep, beginSteps, readSteps } from '../src/main/panelTranscript.ts'
import { appendFile, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BuildStep } from '../src/shared/panel.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

const step = (at: number, kind: BuildStep['kind'], text: string): BuildStep => ({ at, kind, text })

const dir = await mkdtemp(join(tmpdir(), 'layers-steps-'))

// A panel that has never been built has no file, and that is not an error —
// the same rule the log follows.
check('no file is no steps', await readSteps(dir), [])

await beginSteps(dir)
await appendStep(dir, step(0, 'start', 'a sortable table of sales.csv'))
await appendStep(dir, step(1.2, 'tool', 'Read — sales.csv'))
await appendStep(dir, step(4.5, 'error', 'Mistral returned 429 — retrying in 3.0s.'))
await appendStep(dir, step(9, 'done', 'Done.'))

// The point of the whole exercise: what the panel showed while it built is
// still there to read after the window that was watching it has gone.
check('what the builder did survives the window that watched it', await readSteps(dir), [
  step(0, 'start', 'a sortable table of sales.csv'),
  step(1.2, 'tool', 'Read — sales.csv'),
  step(4.5, 'error', 'Mistral returned 429 — retrying in 3.0s.'),
  step(9, 'done', 'Done.'),
])

// One build's worth. A revision is a new build, not a continuation — the same
// rule the 'start' step applies to the panel's own list.
await beginSteps(dir)
check('a new build starts from nothing', await readSteps(dir), [])
await appendStep(dir, step(0, 'start', 'sort by date instead'))
check('and records only itself', (await readSteps(dir)).length, 1)

// The reason this is one JSON object per line: a build that died with the app
// leaves a half-written tail, and everything before it is still good.
await appendFile(join(dir, 'steps.jsonl'), '{"at":1,"kind":"tool","te', 'utf8')
check('a half-written line does not cost the rest', (await readSteps(dir)).length, 1)

// Written by nobody we trust to be careful — a file a person edited, or an
// older version of this app.
await beginSteps(dir)
await appendFile(
  join(dir, 'steps.jsonl'),
  ['{"at":0,"kind":"start","text":"ok"}', '{"at":1,"kind":"invented","text":"x"}', '{"kind":"tool","text":"no at"}', '  ', 'null'].join('\n') + '\n',
  'utf8',
)
check('an unknown kind is dropped rather than rendered', await readSteps(dir), [step(0, 'start', 'ok')])

// Appended rather than rewritten, so a build in progress is readable from
// another process while it runs.
await beginSteps(dir)
await appendStep(dir, step(0, 'start', 'one'))
const partial = await readFile(join(dir, 'steps.jsonl'), 'utf8')
check('each step is its own line', partial.endsWith('\n'), true)
check('and the file is only as long as the build so far', partial.split('\n').filter((line) => line !== '').length, 1)

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
