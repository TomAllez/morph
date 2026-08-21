import { createConsent, type ConsentDecision } from '../src/main/panelConsent.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}` + (ok ? '' : `  got ${JSON.stringify(actual)}`))
}

/**
 * A stand-in for the dialog, counting how often the user was interrupted.
 *
 * `gated` holds every question open until `open()` is called, which is how the
 * concurrency case is expressed: callers can only overlap on one dialog if the
 * dialog is still on screen when the second one arrives.
 */
function harness(answer: ConsentDecision, { gated = false }: { gated?: boolean } = {}) {
  const asked: string[] = []
  const granted: string[] = []
  let open = (): void => {}
  const gate = gated ? new Promise<void>((resolve) => (open = resolve)) : Promise.resolve()

  const consent = createConsent({
    ask: async (panelId, host) => {
      asked.push(`${panelId}/${host}`)
      await gate
      return answer
    },
    grant: async (panelId, host) => {
      granted.push(`${panelId}/${host}`)
    },
  })
  return { consent, asked, granted, open: (): void => open() }
}

/* ------------------------------------------------------------- answers -- */

{
  const { consent, asked, granted } = harness('always')
  check('always allows', await consent.consider('rates', 'api.example.com'), true)
  check('always is written to the manifest', granted, ['rates/api.example.com'])
  check('and is not asked again', await consent.consider('rates', 'api.example.com'), true)
  check('so the user saw one dialog', asked.length, 1)
}

{
  const { consent, asked, granted } = harness('session')
  check('session allows', await consent.consider('rates', 'api.example.com'), true)
  // The distinction that makes "for now" mean anything.
  check('session is not written anywhere', granted, [])
  check('and is not asked again', await consent.consider('rates', 'api.example.com'), true)
  check('so the user saw one dialog', asked.length, 1)
}

{
  const { consent, asked } = harness('deny')
  check('deny refuses', await consent.consider('rates', 'evil.example.net'), false)
  // The load-bearing case: a panel polling a refused host must not be able to
  // reopen this dialog forever.
  for (let i = 0; i < 20; i += 1) await consent.consider('rates', 'evil.example.net')
  check('a denied host never asks twice', asked.length, 1)
}

/* -------------------------------------------------------------- storms -- */

{
  // Six requests on mount is an ordinary dashboard, not an edge case. Without
  // sharing the question it is six stacked modal dialogs.
  const { consent, asked, open } = harness('always', { gated: true })
  const all = Promise.all(
    Array.from({ length: 6 }, () => consent.consider('dash', 'api.example.com')),
  )
  open()
  const results = await all
  check('concurrent callers all get an answer', results, [true, true, true, true, true, true])
  check('and they shared one dialog', asked.length, 1)
}

{
  const { consent, asked } = harness('always')
  await consent.consider('rates', 'a.example.com')
  await consent.consider('rates', 'b.example.com')
  check('different hosts are asked separately', asked.length, 2)
  const other = harness('always')
  await other.consent.consider('one', 'api.example.com')
  await other.consent.consider('two', 'api.example.com')
  check('and so are different panels', other.asked.length, 2)
}

/* ------------------------------------------------------------ failures -- */

{
  // A dialog that cannot open is not consent. It must not become a yes, and it
  // must not retry into the same failure on every call.
  const asked: string[] = []
  const consent = createConsent({
    ask: async (_panelId, host) => {
      asked.push(host)
      throw new Error('no window')
    },
    grant: async () => undefined,
  })
  check('a broken dialog refuses', await consent.consider('rates', 'api.example.com'), false)
  await consent.consider('rates', 'api.example.com')
  check('and does not retry', asked.length, 1)
}

{
  // The user said yes; failing to record it must not retract the answer.
  const consent = createConsent({
    ask: async () => 'always',
    grant: async () => {
      throw new Error('read-only manifest')
    },
  })
  check('an unwritable grant still allows the call', await consent.consider('r', 'api.x.com'), true)
}

/* ------------------------------------------------------------- forget -- */

{
  const { consent, asked } = harness('session')
  await consent.consider('one', 'api.example.com')
  await consent.consider('two', 'api.example.com')
  consent.forget('one')
  await consent.consider('one', 'api.example.com')
  check('forgetting one panel re-asks it', asked.length, 3)
  await consent.consider('two', 'api.example.com')
  check('and leaves the other settled', asked.length, 3)
  consent.forget()
  await consent.consider('two', 'api.example.com')
  check('forgetting everything re-asks all of it', asked.length, 4)
}

console.log(failures === 0 ? '\nall ok' : `\n${String(failures)} failure(s)`)
process.exit(failures === 0 ? 0 : 1)
