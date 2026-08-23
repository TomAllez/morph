import { parseConversation } from '../src/main/conversationLog.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(
    `${ok ? 'ok  ' : 'FAIL'}  ${label}` +
      (ok ? '' : `  got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`),
  )
}

const line = (id: string, text: string, role = 'user'): string =>
  JSON.stringify({ id, role, text, at: '2026-01-01T00:00:00.000Z' })

check('empty thread', parseConversation(''), [])
check('blank lines are skipped', parseConversation('\n\n').length, 0)

check(
  'messages load in order',
  parseConversation(`${line('a', 'one')}\n${line('b', 'two')}`).map((m) => m.text),
  ['one', 'two'],
)

// A torn tail is the normal crash-during-append case; it must not cost history.
check(
  'a truncated final line does not lose the rest',
  parseConversation(`${line('a', 'one')}\n{"id":"b","role":"user"`).map((m) => m.text),
  ['one'],
)
check(
  'malformed lines are skipped individually',
  parseConversation(`${line('a', 'one')}\nnot json\n${line('c', 'three')}`).map((m) => m.id),
  ['a', 'c'],
)
check(
  'entries missing required fields are dropped',
  parseConversation('{"id":"a","role":"user","text":"no timestamp"}').length,
  0,
)
check(
  'unknown roles are dropped',
  parseConversation(line('a', 'x', 'system')).length,
  0,
)

// Repairs threads written by the build that appended each reply twice.
check(
  'a repeated id is kept once',
  parseConversation(`${line('a', 'one')}\n${line('a', 'one')}`).map((m) => m.id),
  ['a'],
)
check(
  'the first occurrence wins',
  parseConversation(`${line('a', 'original')}\n${line('a', 'later')}`)[0]?.text,
  'original',
)
check(
  'distinct ids with equal text both survive',
  parseConversation(`${line('a', 'same')}\n${line('b', 'same')}`).length,
  2,
)

// Provenance: who wrote a reply is kept with the reply, because the preference
// it came from is a moving target and the transcript is not.
const stamped = (by: unknown): string =>
  JSON.stringify({ id: 'a', role: 'assistant', text: 'hello', at: '2026-01-01T00:00:00.000Z', by })

check('a provider stamp survives the round trip', parseConversation(stamped('mistral'))[0]?.by, 'mistral')
check(
  'two providers in one thread each keep their own',
  parseConversation(`${stamped('claude-code')}\n${stamped('mistral').replace('"a"', '"b"')}`).map(
    (m) => m.by,
  ),
  ['claude-code', 'mistral'],
)
// A stamp we do not recognise is not a reason to lose the message it is on.
check('an unknown provider drops the stamp, not the message', parseConversation(stamped('gpt'))[0], {
  id: 'a',
  role: 'assistant',
  text: 'hello',
  at: '2026-01-01T00:00:00.000Z',
})
check('an unstamped reply simply has none', parseConversation(line('a', 'x', 'assistant'))[0]?.by, undefined)

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
