import { useEffect, useState } from 'react'
import { ask } from './api.ts'

/**
 * Whether Sky has no account to read yet, or null while it finds out. It asks only when the first report
 * is `bare`, with nothing in it at all; `bare` is null until there is one.
 */
export function useUnconnected(bare: boolean | null): boolean | null {
  const [unconnected, setUnconnected] = useState<boolean | null>(null)
  useEffect(() => {
    if (bare === null || unconnected !== null) return
    if (!bare) {
      setUnconnected(false)
      return
    }
    let alive = true
    const read = <T>(page: string) => ask<T>(`/settings/_api/connections${page}`).catch(() => null)
    void Promise.all([
      read<{ google: { accounts: unknown[] } }>(''),
      read<{ installed: boolean }>('/slack'),
      read<{ connected: boolean }>('/beeper'),
    ]).then(([main, slack, beeper]) => {
      // An account that can't be read right now is still connected. The page says so another way.
      if (alive) setUnconnected(main?.google.accounts.length === 0 && !slack?.installed && !beeper?.connected)
    })
    return () => {
      alive = false
    }
  }, [bare, unconnected])
  return bare === false ? false : unconnected
}
