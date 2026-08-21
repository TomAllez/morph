/**
 * Asking, once, before a panel reaches a host it never declared (DESIGN §4).
 *
 * Default-deny is right and it is also, on its own, a dead end: a builder that
 * forgets a hostname produces a panel that refuses its own calls, and the user
 * meets an error message instead of a working panel. So a refusal becomes a
 * question rather than a verdict — and that question is the consent moment §4
 * admits the network grant otherwise lacks. One mechanism, both problems.
 *
 * Three answers, chosen so that no answer can produce a storm:
 *
 * - **always** — written into `manifest.json`. The grant outlives the session
 *   because it is now declared, like every other grant in this app.
 * - **session** — allowed until the app exits, written nowhere. For the one-off
 *   look, where a permanent grant would be a lie about intent.
 * - **deny** — *also remembered for the session*. This is the load-bearing one:
 *   a panel polling in a loop would otherwise reopen the dialog forever, and a
 *   modal you cannot escape is worse than the capability it was guarding.
 *
 * Free of Electron imports — `ask` and `grant` are injected — so the part with
 * the tricky semantics is testable without a window.
 */

export type ConsentDecision = 'always' | 'session' | 'deny'

export interface ConsentOptions {
  /** Put the question to the user. */
  readonly ask: (panelId: string, host: string) => Promise<ConsentDecision>
  /** Persist an `always` into the panel's manifest. */
  readonly grant: (panelId: string, host: string) => Promise<void>
}

export interface Consent {
  /**
   * Whether this panel may reach this host, asking if it is not yet settled.
   *
   * Concurrent calls for the same panel and host share one question. A panel
   * that fires six requests on mount asks once and gets six answers — without
   * this, the first render of an ordinary dashboard is six stacked dialogs.
   */
  consider(panelId: string, host: string): Promise<boolean>
  /** Drop remembered answers. All of them, or one panel's. */
  forget(panelId?: string): void
}

const key = (panelId: string, host: string): string => `${panelId}\n${host.toLowerCase()}`

export function createConsent({ ask, grant }: ConsentOptions): Consent {
  /** Settled for this session: true allowed, false refused. */
  const settled = new Map<string, boolean>()
  /** Questions currently on screen, so concurrent askers can share one. */
  const asking = new Map<string, Promise<boolean>>()

  return {
    async consider(panelId, host) {
      const id = key(panelId, host)

      const known = settled.get(id)
      if (known !== undefined) return known

      const inFlight = asking.get(id)
      if (inFlight !== undefined) return inFlight

      const question = (async (): Promise<boolean> => {
        let decision: ConsentDecision
        try {
          decision = await ask(panelId, host)
        } catch {
          // A dialog that failed to open is not consent. Refuse, and refuse
          // quietly for the session rather than retrying into the same failure.
          decision = 'deny'
        }

        if (decision === 'always') {
          try {
            await grant(panelId, host)
          } catch {
            // The call is still allowed — the user said yes. It simply will not
            // be remembered past this session, which is a smaller failure than
            // refusing something that was just approved.
          }
        }

        const allowed = decision !== 'deny'
        settled.set(id, allowed)
        return allowed
      })()

      asking.set(id, question)
      try {
        return await question
      } finally {
        asking.delete(id)
      }
    },

    forget(panelId) {
      if (panelId === undefined) {
        settled.clear()
        return
      }
      // A panel rebuilt into something else should not inherit the answers given
      // to what it used to be.
      for (const id of [...settled.keys()]) {
        if (id.startsWith(`${panelId}\n`)) settled.delete(id)
      }
    },
  }
}
