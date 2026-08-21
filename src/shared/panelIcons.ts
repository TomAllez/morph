/**
 * The icon vocabulary a panel may declare (DESIGN §3).
 *
 * A closed set, for the same reason the stdlib is one: panels look like each
 * other because they are drawn from the same parts. An open pick of all ~2000
 * lucide icons would also defeat static analysis — a name only known at runtime
 * cannot be tree-shaken, so the whole set would land in the renderer bundle.
 *
 * Chosen to cover what a panel *is* rather than to be a general icon picker:
 * every entry names a kind of tool someone would build. Add deliberately — this
 * is a contract shared by the builder's validation and the shell's rendering,
 * and a name here must have a matching component in `PanelIcon`.
 *
 * Names are lucide's own kebab-case ids, so they are searchable at lucide.dev
 * without a translation step.
 */
export const PANEL_ICONS = [
  // Tables and lists
  'table',
  'columns-3',
  'rows-3',
  'list',
  'list-tree',
  'kanban',
  // Charts
  'bar-chart-3',
  'line-chart',
  'pie-chart',
  'area-chart',
  'scatter-chart',
  'trending-up',
  'activity',
  'gauge',
  // Space, geometry, geography
  'box',
  'boxes',
  'map',
  'globe',
  'orbit',
  'mountain',
  'layers',
  // Code and text
  'code',
  'terminal',
  'file-text',
  'file-json',
  'braces',
  'binary',
  'type',
  // Media
  'image',
  'film',
  'camera',
  'music',
  'mic',
  'audio-waveform',
  'palette',
  // Time
  'calendar',
  'calendar-days',
  'clock',
  'timer',
  'history',
  'hourglass',
  // Graphs and flow
  'network',
  'git-branch',
  'git-compare',
  'route',
  'spline',
  'workflow',
  // Systems
  'cpu',
  'server',
  'database',
  'hard-drive',
  'signal',
  'wifi',
  // Science and instruments
  'beaker',
  'flask-conical',
  'microscope',
  'dna',
  'atom',
  'thermometer',
  // Documents and money
  'notebook',
  'book-open',
  'receipt',
  'wallet',
  'calculator',
  'percent',
  // Controls and inspection
  'sliders-horizontal',
  'cog',
  'toggle-left',
  'filter',
  'search',
  'scan',
  'crosshair',
  // Generic, and the fallback
  'layout-dashboard',
  'panel-top',
  'shapes',
  'square-dashed',
] as const

export type PanelIcon = (typeof PANEL_ICONS)[number]

/**
 * What a panel shows before its builder has declared anything — and what an
 * unrecognised name falls back to. Deliberately a neutral placeholder rather
 * than a warning glyph: a panel mid-build is a normal state, not a fault.
 */
export const DEFAULT_PANEL_ICON: PanelIcon = 'square-dashed'

const KNOWN = new Set<string>(PANEL_ICONS)

export function isPanelIcon(value: unknown): value is PanelIcon {
  return typeof value === 'string' && KNOWN.has(value)
}

/**
 * Coerce whatever is in a manifest into a name the shell can render.
 *
 * Accepts lucide's PascalCase spelling as well as its kebab ids, because a model
 * writing `BarChart3` has picked the right icon and spelled it the other
 * legitimate way — rejecting that would lose information for no reason. Anything
 * still unrecognised becomes the default, in keeping with the rest of manifest
 * parsing: a wrong icon must never cost you the panel.
 */
export function asPanelIcon(value: unknown): PanelIcon {
  if (typeof value !== 'string') return DEFAULT_PANEL_ICON
  const kebab = value
    .trim()
    // BarChart3 -> bar-chart-3, and Table2 -> table-2.
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Za-z])([0-9])/g, '$1-$2')
    .toLowerCase()
  return isPanelIcon(kebab) ? kebab : DEFAULT_PANEL_ICON
}
