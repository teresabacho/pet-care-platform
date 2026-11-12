import { useEffect, useState } from 'react'
import type { PhoneWalkStatusDto } from '@pet-care/shared'

const POLL_MS = 15_000

/**
 * Polls a caretaker phone status ([M]) every 15 s. `load` must be stable (useCallback);
 * null stops polling and the hook returns null.
 */
export function usePhoneWalkStatus(load: (() => Promise<PhoneWalkStatusDto>) | null): PhoneWalkStatusDto | null {
  const [result, setResult] = useState<{ load: unknown; status: PhoneWalkStatusDto } | null>(null)
  useEffect(() => {
    if (!load) return
    let cancelled = false
    const tick = () =>
      load()
        .then((status) => !cancelled && setResult({ load, status }))
        .catch(() => undefined)
    tick()
    const t = setInterval(tick, POLL_MS)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [load])
  // A value loaded by an older loader (other booking / polling stopped) is never shown.
  return load && result?.load === load ? result.status : null
}
