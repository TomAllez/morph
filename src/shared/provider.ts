/**
 * Which backend runs an agent turn (DESIGN §11).
 *
 * The name is shared with the renderer because choosing a provider is a
 * preference, not a project decision — but nothing else about a provider
 * crosses this line. Endpoints, message shapes and credentials stay in main.
 */
export const PROVIDERS = ['claude-code', 'claude-api', 'mistral'] as const

export type ProviderName = (typeof PROVIDERS)[number]

export function isProviderName(value: unknown): value is ProviderName {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value)
}

/** What each provider is called on screen, and what it needs before it runs. */
export const PROVIDER_LABELS: Readonly<Record<ProviderName, string>> = {
  'claude-code': 'Claude Code',
  'claude-api': 'Claude API',
  mistral: 'Mistral',
}

/**
 * The default model per provider, used when the preference leaves it blank.
 *
 * Blank rather than pre-filled on purpose: a stored model name is a thing that
 * goes stale silently, and "whatever this provider calls its current large
 * model" is what almost everyone means.
 */
export const PROVIDER_MODELS: Readonly<Record<ProviderName, string>> = {
  // The SDK picks up the user's own Claude Code configuration for this.
  'claude-code': '',
  'claude-api': 'claude-opus-5',
  mistral: 'mistral-large-latest',
}

/**
 * The environment variable each provider reads its key from.
 *
 * Shared rather than kept in main because the settings dialog has to *name* it
 * — "set MISTRAL_API_KEY" is the whole remedy, and a UI that said "set the
 * environment variable" would be describing a fix nobody can follow. The name
 * is not the secret; only main ever reads the value.
 */
export const PROVIDER_ENV_KEYS: Readonly<Record<ProviderName, string>> = {
  'claude-code': '',
  'claude-api': 'ANTHROPIC_API_KEY',
  mistral: 'MISTRAL_API_KEY',
}

/**
 * Where a provider's credential came from, derived at read time and never
 * stored (I8). The key itself never leaves main — the renderer is told that one
 * exists and where it was found, which is everything the UI has to say.
 */
export type KeySource = 'environment' | 'stored' | 'none'

export interface AgentSettings {
  readonly provider: ProviderName
  /** Empty means "this provider's default", resolved when a turn runs. */
  readonly model: string
  /** Derived: whether this provider can actually run right now. */
  readonly key: KeySource
  /**
   * The environment is deciding, not the preference — `LAYERS_PROVIDER` is set.
   * Derived too, and worth surfacing: a control that silently does nothing is
   * worse than one that says who is holding it.
   */
  readonly overridden: boolean
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  provider: 'claude-code',
  model: '',
  key: 'none',
  overridden: false,
}

/**
 * True when the provider needs a key of its own to run at all.
 *
 * `claude-code` is the exception rather than the rule: it inherits whatever
 * the user's own Claude Code is signed in with, which is why the same model
 * family appears twice in this list and only one of the two asks for a key.
 */
export function needsKey(provider: ProviderName): boolean {
  return provider !== 'claude-code'
}
