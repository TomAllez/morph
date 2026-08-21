/**
 * What a panel is allowed to open in the OS browser.
 *
 * A panel frame cannot navigate and cannot open a window: its sandbox grants
 * `allow-scripts allow-same-origin` and nothing else (PanelFrame.tsx). That
 * leaves `open:external` as the single way out of a panel, so it is the single
 * place where a panel's string reaches the operating system — and the OS honours
 * far more than the web. `file:` opens a file manager, `mailto:` a mail client,
 * and any app-registered scheme launches a program with an argument the panel
 * chose. `shell.openExternal` on unvetted input is a known escape, not a
 * theoretical one.
 *
 * So: the two schemes a link can plausibly mean, and nothing else. A panel that
 * wants to open something outside the web is a panel asking for a capability
 * that should be designed, not smuggled through a link.
 */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])

/**
 * The URL to hand the OS, or null if a panel may not open it.
 *
 * Returns the parsed `href` rather than the input: parsing is what settles what
 * the scheme actually is, and passing the original string on would let the two
 * disagree.
 */
export function externalUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null

  let url: URL
  try {
    url = new URL(input)
  } catch {
    // Relative, or not a URL at all. A panel has no base to be relative to.
    return null
  }

  return ALLOWED_PROTOCOLS.has(url.protocol) ? url.href : null
}
