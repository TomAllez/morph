/**
 * Project types shared by main, preload, and renderer.
 *
 * A project is just a folder that contains a `.layers/` directory (DESIGN §8).
 * There is no registry and no hidden database: the folder is the truth, so a
 * project can be moved, copied, or committed to git like anything else.
 */

export interface Project {
  readonly path: string
  readonly name: string
  /** `path` with `$HOME` collapsed to `~`. Main owns this: it knows home. */
  readonly displayPath: string
  readonly lastOpenedAt: string
}

export interface Suggestion {
  readonly path: string
  readonly label: string
}

/**
 * What pressing Enter on the current input would actually do. The renderer shows
 * this verbatim before acting, so a `create` or `link` is never a surprise.
 */
export type ProjectTarget =
  | { readonly action: 'idle' }
  | { readonly action: 'open'; readonly path: string; readonly name: string }
  | {
      readonly action: 'link'
      readonly path: string
      readonly name: string
      readonly entries: number
      readonly isGitRepo: boolean
    }
  | { readonly action: 'create'; readonly path: string; readonly name: string }
  | { readonly action: 'error'; readonly message: string }

export interface Resolution {
  readonly input: string
  readonly resolved: string
  readonly target: ProjectTarget
  /** Sibling/child directories matching what's typed. */
  readonly suggestions: readonly Suggestion[]
}

export const PROJECT_CHANNELS = {
  resolve: 'projects:resolve',
  open: 'projects:open',
  browse: 'projects:browse',
  recents: 'projects:recents',
  lastOpened: 'projects:lastOpened',
  reset: 'projects:reset',
} as const

/** What a reset removed. Counted before deleting, so it is what actually went. */
export interface ProjectDataSummary {
  readonly panels: number
  readonly messages: number
  readonly archives: number
}

export const LAYERS_DIR = '.layers'
export const PROJECT_FILE = 'project.json'
export const PROJECT_SCHEMA_VERSION = 1
