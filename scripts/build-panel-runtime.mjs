// Bundles the in-frame panel runtime (React + hooks) into one ESM file.
//
// Pre-built rather than bundled per panel: a panel transform then costs a few
// milliseconds instead of tens, every panel frame shares one vetted copy, and
// the result works in a packaged app where node_modules is inside an asar and
// unreadable to esbuild at runtime.
import { build } from 'esbuild'
import { mkdir } from 'node:fs/promises'

const outfile = 'out/panel-runtime/runtime.js'
await mkdir('out/panel-runtime', { recursive: true })

const result = await build({
  entryPoints: ['src/panel-runtime/index.ts'],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  sourcemap: false,
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
})

const bytes = Object.values(result.metafile.outputs)[0]?.bytes ?? 0
console.log(`panel runtime  ${outfile}  ${(bytes / 1024).toFixed(1)} kB`)
