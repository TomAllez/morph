/**
 * Files dropped into the conversation.
 *
 * They land in `.layers/files/` — inside the workspace so they travel with the
 * project, but outside `conversation/` so they are not swept up by the
 * gitignore that keeps chat history local. A dropped file is an input to the
 * work, not a transcript of it.
 */
export interface AttachedFile {
  readonly name: string
  /** Relative to the project root, which is what the builder reads against. */
  readonly relativePath: string
  readonly bytes: number
}

export const FILES_CHANNELS = {
  attach: 'files:attach',
} as const

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
