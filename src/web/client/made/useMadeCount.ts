import { useEffect, useState } from 'react'
import { madeApi } from './api.ts'
import { onSeenChanged, readSeen } from './seen.ts'

export interface MadeCount {
  /** Everything Sky has made */
  total: number
  /** What it made since this browser last opened Sky Made */
  fresh: number
}

const EVERY_MS = 30_000

/**
 * How much Sky Made holds, for the rows that lead to it. Asked only while `enabled` and the page
 * is in view: every open tab would otherwise ask on its own.
 */
export function useMadeCount(enabled: boolean): MadeCount | null {
  const [count, setCount] = useState<MadeCount | null>(null)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    const read = () => {
      if (document.visibilityState !== 'visible') return
      const seen = readSeen()
      madeApi<MadeCount>('/count' + (seen ? `?since=${encodeURIComponent(seen)}` : ''))
        .then((next) => alive && setCount(next))
        .catch(() => {})
    }
    read()
    const stopListening = onSeenChanged(read)
    document.addEventListener('visibilitychange', read)
    const timer = setInterval(read, EVERY_MS)
    return () => {
      alive = false
      stopListening()
      document.removeEventListener('visibilitychange', read)
      clearInterval(timer)
    }
  }, [enabled])
  return enabled ? count : null
}
