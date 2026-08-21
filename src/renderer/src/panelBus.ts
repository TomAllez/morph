/**
 * Routes an action invocation to the frame that owns it.
 *
 * A module-level registry rather than props or refs: the control lives in the
 * panel's chrome (rendered by the shell) while the handler lives inside the
 * frame, and those two are deliberately far apart in the tree. Threading a ref
 * through the layout to bridge them would couple the arrangement to the
 * transport for no benefit.
 */
type Invoke = (name: string, args: Record<string, unknown>, call: string | null) => void

const frames = new Map<string, Invoke>()

export function registerPanelFrame(id: string, invoke: Invoke): () => void {
  frames.set(id, invoke)
  return () => {
    if (frames.get(id) === invoke) frames.delete(id)
  }
}

/**
 * No-op when the panel is still loading — a control cannot outrun its frame.
 *
 * `call` is null for a click on the rendered control, where nobody is waiting
 * for a return value, and set when the agent invoked it and is.
 */
export function invokePanelAction(
  id: string,
  name: string,
  args: Record<string, unknown> = {},
  call: string | null = null,
): void {
  const frame = frames.get(id)
  if (frame !== undefined) {
    frame(name, args, call)
    return
  }
  // A call the agent is waiting on cannot simply be dropped: silence here is a
  // turn that hangs until the timeout, blaming the handler for a frame that was
  // never there.
  if (call !== null) {
    void window.layers.panels.actionResult(
      call,
      null,
      `"${id}" has no running frame, so "${name}" could not be called.`,
    )
  }
}
