import { checkPanelSource, isImportable } from '../src/main/panelTransform.ts'

let failures = 0
const check = async (
  label: string,
  source: string,
  expectOk: boolean,
  needle?: string,
  declared: readonly string[] = [],
) => {
  const result = await checkPanelSource('demo', source, declared)
  let ok = result.ok === expectOk
  if (ok && needle !== undefined && !result.ok) ok = result.error.includes(needle)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}` + (ok ? '' : `  -> ${JSON.stringify(result)}`))
}

const check2 = (label: string, actual: unknown, expected: unknown): void => {
  const ok = actual === expected
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}` + (ok ? '' : `  got ${JSON.stringify(actual)}`))
}

await check('a plain component compiles', 'export default function P() { return <div>hi</div> }', true)
await check(
  'stdlib imports are allowed',
  "import { usePanelState, useState } from '@layers/panel'\nexport default function P() { return <p>x</p> }",
  true,
)
// The frame's import map answers four specifiers; anything else dies silently
// inside the iframe, so it has to be caught where it can be reported.
await check(
  'npm imports are rejected',
  "import _ from 'lodash'\nexport default function P() { return <p>x</p> }",
  false,
  'not importable by this panel',
)
await check(
  'the rejection names what is available',
  "import x from 'd3'\nexport default function P() { return <p/> }",
  false,
  '@layers/panel',
)
await check('relative imports are allowed', "import { a } from './helper'\nexport default a", true)
await check('a syntax error is rejected', 'export default function P() { return <div> }', false)

/* -------------------------------------------------- declared packages ----- */

// This check and the frame's import map must agree exactly. A specifier accepted
// here but unmapped there fails opaquely inside the iframe — the failure this
// check exists to prevent.
check2('always-importable needs no declaration', isImportable('react', []), true)
check2('@layers/panel is always importable', isImportable('@layers/panel', []), true)
check2('an undeclared package is refused', isImportable('three', []), false)
check2('a declared package is importable', isImportable('three', ['three']), true)
check2(
  'a declared package covers its subpaths, matching the import map',
  isImportable('three/examples/jsm/controls/OrbitControls.js', ['three']),
  true,
)
check2('a different package is still refused', isImportable('lodash', ['three']), false)
// `threejs` is not `three`: a prefix that is not a path boundary must not pass.
check2('a name that merely starts the same is refused', isImportable('threejs', ['three']), false)

const usesThree = "import * as THREE from 'three'\nexport default function P() { return <div /> }\n"
await check('an undeclared import is refused', usesThree, false, 'dependencies')
await check('the same import is fine once declared', usesThree, true, undefined, ['three'])
await check(
  'a subpath of a declared package is fine',
  "import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'\nexport default function P() { return <div /> }\n",
  true,
  undefined,
  ['three'],
)

console.log(failures === 0 ? '\nall passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
