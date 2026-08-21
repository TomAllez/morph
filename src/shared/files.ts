/**
 * Files dropped into the conversation.
 *
 * They land at the project root, under their own names, beside whatever else
 * the work is made of. A dropped file is an input to the work, not a transcript
 * of it, and it belongs where a person would look for it: a project folder
 * should be legible in a file manager without knowing Layers exists. `.layers/`
 * holds what Layers made; the root holds what the work is about.
 */
export interface AttachedFile {
  readonly name: string
  /** Relative to the project root, which is what the builder reads against. */
  readonly relativePath: string
  readonly bytes: number
}

export const FILES_CHANNELS = {
  attach: 'files:attach',
  pick: 'files:pick',
} as const

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * The message a draft carrying attachments actually sends.
 *
 * A dropped file is staged on the composer rather than sent on arrival, so by
 * the time this runs the user has had their say. Their words go first: they are
 * the instruction, and the file list is context for it. The paths are in the
 * text rather than a side channel because the agent needs them to act and you
 * need to see what you sent.
 *
 * An empty draft is not an error — dropping a file and pressing Enter is a
 * complete thought, and it produces the bare announcement on its own.
 */
export function withAttachments(text: string, files: readonly AttachedFile[]): string {
  if (files.length === 0) return text
  const heading = files.length === 1 ? 'Attached file:' : `Attached ${String(files.length)} files:`
  const list = files.map((file) => `- ${file.relativePath} (${formatBytes(file.bytes)})`).join('\n')
  return text === '' ? `${heading}\n${list}` : `${text}\n\n${heading}\n${list}`
}
