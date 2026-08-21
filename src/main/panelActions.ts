/**
 * Calls waiting on an answer from a panel (DESIGN §3, §13).
 *
 * An action used to be fire-and-forget, on the reasonable grounds that it
 * mutates the panel and the result is on screen. That is true of a button and
 * false of an action whose entire purpose is to answer something — "what is on
 * this page", "what did the user pick" — which the agent cannot see.
 *
 * So a call gets an id, and the reply comes back along the same path the
 * invocation went out on. Two properties matter more than the plumbing:
 *
 * - **Every call settles.** A frame that reloads mid-call, a handler that never
 *   returns, a panel closed while the agent waits — each would otherwise hang
 *   the turn forever, and there is no user-facing way to cancel one.
 * - **A late reply is dropped, not misattributed.** Ids are never reused, so a
 *   timed-out call whose answer arrives afterwards resolves nothing rather than
 *   resolving whatever call happens to be in flight now.
 *
 * Free of Electron imports, so the timeout and correlation rules are testable
 * without a window.
 */

/** Long enough for a page read, short enough that a wedged panel is not a hung turn. */
export const CALL_TIMEOUT_MS = 15_000

export interface PendingCalls {
  /** Register a call and wait for it. Rejects on error, refusal, or timeout. */
  begin(call: string, describe: string, timeoutMs?: number): Promise<string>
  /** Deliver a reply. Unknown or already-settled ids are ignored. */
  settle(call: string, value: string | null, error: string | null): void
  /** Fail everything outstanding — a reload or a closed window answers nothing. */
  abandon(reason: string): void
}

export function createPendingCalls(): PendingCalls {
  interface Waiting {
    resolve: (value: string) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  }
  const waiting = new Map<string, Waiting>()

  const finish = (call: string): Waiting | undefined => {
    const found = waiting.get(call)
    if (found !== undefined) {
      clearTimeout(found.timer)
      waiting.delete(call)
    }
    return found
  }

  return {
    begin(call, describe, timeoutMs = CALL_TIMEOUT_MS) {
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(call)
          // Named, because the agent's next move depends on which it was: a
          // handler that is slow is not the same as an action that does not
          // return anything, and both look like silence from here.
          reject(
            new Error(
              `${describe} did not answer within ${String(timeoutMs / 1000)}s. ` +
                `If the action is not meant to return a value, call it and read the panel instead.`,
            ),
          )
        }, timeoutMs)
        waiting.set(call, { resolve, reject, timer })
      })
    },

    settle(call, value, error) {
      const found = finish(call)
      if (found === undefined) return
      if (error !== null) found.reject(new Error(error))
      else found.resolve(value ?? '')
    },

    abandon(reason) {
      for (const call of [...waiting.keys()]) finish(call)?.reject(new Error(reason))
    },
  }
}
