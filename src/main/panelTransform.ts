import { transform } from 'esbuild'

/**
 * JSX → JS for one panel file.
 *
 * Shared by the protocol handler (which serves it) and the builder (which
 * validates before writing). Same rules both times, so a panel that the builder
 * accepted cannot fail to load for a reason the builder never saw.
 */

/**
 * Always available: the frame's import map answers these for every panel.
 * Anything beyond them has to be declared (DESIGN §5).
 */
export const ALWAYS_IMPORTABLE = ['react', 'react/jsx-runtime', 'react-dom/client', '@layers/panel']

export class PanelSourceError extends Error {}

/**
 * Whether a panel may import this specifier.
 *
 * A declared package covers its subpaths — `three` grants
 * `three/examples/jsm/controls/OrbitControls.js` — because the import map grants
 * exactly the same thing via its trailing-slash entry. The two must agree: a
 * specifier accepted here and unmapped there fails opaquely inside the iframe,
 * which is the failure this check exists to prevent.
 */
export function isImportable(specifier: string, declared: readonly string[]): boolean {
  if (ALWAYS_IMPORTABLE.includes(specifier)) return true
  return declared.some((name) => specifier === name || specifier.startsWith(`${name}/`))
}

export async function transformPanelSource(
  id: string,
  source: string,
  declared: readonly string[] = [],
): Promise<string> {
  let code: string
  try {
    const result = await transform(source, {
      loader: 'jsx',
      format: 'esm',
      target: 'es2022',
      jsx: 'automatic',
      jsxDev: false,
      sourcefile: `${id}/panel.jsx`,
    })
    code = result.code
  } catch (error) {
    throw new PanelSourceError(error instanceof Error ? error.message : String(error))
  }

  for (const match of code.matchAll(/\bfrom\s*"([^"]+)"/g)) {
    const specifier = match[1] ?? ''
    if (specifier.startsWith('./') || specifier.startsWith('../')) continue
    if (!isImportable(specifier, declared)) {
      // Names the fix, because the builder can act on it: the package is
      // available, it just has to be declared alongside the source.
      throw new PanelSourceError(
        `"${specifier}" is not importable by this panel. Always available: ` +
          `${ALWAYS_IMPORTABLE.join(', ')}. ` +
          (declared.length === 0
            ? 'This panel declares no packages — pass it in `dependencies` to write_panel.'
            : `This panel declares: ${declared.join(', ')}. Add it to \`dependencies\` to import it.`),
      )
    }
  }

  return code
}

/** True/error form, for the builder's write path. */
export async function checkPanelSource(
  id: string,
  source: string,
  declared: readonly string[] = [],
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await transformPanelSource(id, source, declared)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
