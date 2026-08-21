/**
 * Routes an action invocation to the frame that owns it.
 *
 * A module-level registry rather than props or refs: the control lives in the
 * panel's chrome (rendered by the shell) while the handler lives inside the
 * frame, and those two are deliberately far apart in the tree. Threading a ref
 * through the layout to bridge them would couple the arrangement to the
 * transport for no benefit.
 */
type Invoke = (name: string, args: Record<string, unknown>) => void

const frames = new Map<string, Invoke>()

export function registerPanelFrame(id: string, invoke: Invoke): () => void {
  frames.set(id, invoke)
  return () => {
    if (frames.get(id) === invoke) frames.delete(id)
  }
}

/** No-op when the panel is still loading — a control cannot outrun its frame. */
export function invokePanelAction(
  id: string,
  name: string,
  args: Record<string, unknown> = {},
): void {
  frames.get(id)?.(name, args)
}
