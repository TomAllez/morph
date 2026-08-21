import { createPendingCalls } from '../src/main/panelActions.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}` + (ok ? '' : `  got ${JSON.stringify(actual)}`))
}
const caught = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
    return '(resolved)'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/* ------------------------------------------------------------ answering -- */

{
  const calls = createPendingCalls()
  const answer = calls.begin('c1', '"get_page" on "browser"')
  calls.settle('c1', '<html>hi</html>', null)
  check('a value comes back to its caller', await answer, '<html>hi</html>')
}

{
  const calls = createPendingCalls()
  const answer = calls.begin('c1', '"boom" on "p"')
  calls.settle('c1', null, 'handler threw')
  check('an error comes back as a rejection', await caught(answer), 'handler threw')
}

{
  // An action that just does something returns nothing, and that is not a
  // failure — the caller turns it into "Called x on y."
  const calls = createPendingCalls()
  const answer = calls.begin('c1', '"reset" on "p"')
  calls.settle('c1', null, null)
  check('a handler returning nothing resolves empty', await answer, '')
}

/* ------------------------------------------------------------- settling -- */

{
  // Every call must settle. Without a timeout a wedged panel hangs the turn,
  // and there is no way for anyone to cancel it.
  const calls = createPendingCalls()
  const message = await caught(calls.begin('c1', '"slow" on "p"', 20))
  check('a call that is never answered times out', message.includes('did not answer'), true)
  check('and the message names the action', message.includes('"slow" on "p"'), true)
}

{
  // The reply arrives after the caller gave up. It must not be handed to
  // whatever call happens to be in flight now.
  const calls = createPendingCalls()
  const first = calls.begin('c1', 'first', 20)
  check('the first call times out', (await caught(first)).includes('did not answer'), true)
  calls.settle('c1', 'late answer', null)
  const second = calls.begin('c2', 'second')
  calls.settle('c2', 'correct answer', null)
  check('a late reply does not resolve a later call', await second, 'correct answer')
}

{
  const calls = createPendingCalls()
  const answer = calls.begin('c1', 'x')
  calls.settle('c1', 'first', null)
  // A frame that replies twice must not be able to reject a settled promise.
  calls.settle('c1', null, 'second')
  check('a duplicate reply is ignored', await answer, 'first')
}

{
  const calls = createPendingCalls()
  // Nothing is waiting on this; it must not throw.
  calls.settle('unknown', 'x', null)
  check('an unknown id is ignored', true, true)
}

{
  const calls = createPendingCalls()
  const a = calls.begin('c1', 'a')
  const b = calls.begin('c2', 'b')
  calls.abandon('the panel reloaded')
  check('abandoning fails everything outstanding', await caught(a), 'the panel reloaded')
  check('all of it', await caught(b), 'the panel reloaded')
}

{
  const calls = createPendingCalls()
  const first = calls.begin('c1', 'a')
  const second = calls.begin('c2', 'b')
  calls.settle('c2', 'second done', null)
  calls.settle('c1', 'first done', null)
  // Two calls in flight, answered out of order: each gets its own reply.
  check('replies are matched by id, not by order', [await first, await second], [
    'first done',
    'second done',
  ])
}

console.log(failures === 0 ? '\nall ok' : `\n${String(failures)} failure(s)`)
process.exit(failures === 0 ? 0 : 1)
