import { useEffect, useState } from 'react'
import type { BuildStep } from '@shared/panel'

/**
 * How long a build has run, and how long it has been silent.
 *
 * Steps carry time *since the build started*, which is what makes the log
 * readable but cannot say how long ago the last one landed — and the silence is
 * the diagnosis. So the arrival is stamped here, against the wall clock, and
 * ticked while the build is live.
 *
 * A number that keeps moving means working. A number that stops means stuck.
 * That distinction is the entire reason this exists.
 */
export interface BuildClock {
  /** Seconds since the build started. */
  readonly total: number
  /** Seconds since the last step arrived. */
  readonly quiet: number
}

export function useBuildClock(steps: readonly BuildStep[], busy: boolean): BuildClock {
  const [lastAt, setLastAt] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setLastAt(Date.now())
    setNow(Date.now())
  }, [steps.length])

  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [busy])

  const quiet = Math.max(0, Math.floor((now - lastAt) / 1000))
  const last = steps[steps.length - 1]
  return { total: Math.round((last?.at ?? 0) + (busy ? quiet : 0)), quiet }
}
