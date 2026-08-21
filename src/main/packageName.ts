/**
 * npm's package-name rules, kept apart from the installer.
 *
 * Manifest parsing needs this and nothing else about packages; importing the
 * installer for it would drag esbuild and child_process into every read of a
 * manifest. It is also the check that stops a "name" from arriving as a CLI
 * flag — `--registry` is a valid string and not a valid package.
 */
// The first character is alphanumeric, not merely "a legal name character".
// npm's own rule is laxer and would accept a leading dash, which is how a
// package name becomes `--registry` and the install becomes something else.
const NAME = /^(@[a-z0-9][a-z0-9-._~]*\/)?[a-z0-9][a-z0-9-._~]*$/

export function isValidPackageName(name: string): boolean {
  return name.length <= 214 && NAME.test(name)
}
