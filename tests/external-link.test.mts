import { externalUrl } from '../src/main/externalLink.ts'

let failures = 0
const check = (label: string, actual: unknown, expected: unknown): void => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}` + (ok ? '' : `  got ${JSON.stringify(actual)}`))
}
const refused = (url: unknown) => externalUrl(url) === null

// The case this exists for: a panel linking out to a source it displayed.
check('https passes', externalUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1')
check('http passes', externalUrl('http://localhost:8080/x'), 'http://localhost:8080/x')

// `shell.openExternal` hands these to the OS, which will happily act on them —
// a file manager, a mail client, or a registered app launched with an argument
// the panel chose. None of them are what a link in a panel means.
check('file is refused', refused('file:///etc/passwd'), true)
check('mailto is refused', refused('mailto:a@b.c'), true)
check('an app scheme is refused', refused('ms-msdt:/id PCWDiagnostic'), true)
check('javascript is refused', refused('javascript:alert(1)'), true)
check('data is refused', refused('data:text/html,<script>1</script>'), true)

// The panel's own scheme is not a way out, and must not become one.
check('the panel scheme is refused', refused('layers-panel://panel/x/'), true)

// A panel has no base to be relative to, so these are not links at all.
check('a relative path is refused', refused('/docs/readme'), true)
check('a bare host is refused', refused('example.com'), true)

// The message crosses a postMessage boundary, so the type is not guaranteed.
check('a non-string is refused', refused(42), true)
check('null is refused', refused(null), true)
check('undefined is refused', refused(undefined), true)

// Case in the scheme is not a bypass: URL normalises it, which is why the
// parsed href is what gets returned rather than the input.
check('scheme case is normalised', externalUrl('HTTPS://Example.com'), 'https://example.com/')

console.log(failures === 0 ? '\nall passed' : `\n${String(failures)} failed`)
process.exit(failures === 0 ? 0 : 1)
