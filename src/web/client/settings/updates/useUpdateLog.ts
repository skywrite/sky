import { useEffect, useState } from 'react'
import type { UpdateLog } from '../../../../service/handler/settings/updates.ts'
import { refusalOf } from '../settingsBlocks.tsx'
import { updatesEndpoint } from '../useAbout.ts'
import { awaitingSummary } from './updateDays.ts'

const waitingMs = 5000
const quietMs = 60_000

/** The finished updates. A restart after an update keeps the last list on screen until the service answers again. */
export function useUpdateLog() {
  const [log, setLog] = useState<UpdateLog>()
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      let delay = waitingMs
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      const response = await fetch(`${updatesEndpoint}/log`, { cache: 'no-store', signal }).catch(() => null)
      if (controller.signal.aborted) return
      const refusal = await refusalOf(response)
      const next: UpdateLog | null = refusal ? null : await response!.json().catch(() => null)
      if (controller.signal.aborted) return
      setError(refusal)
      if (next) {
        setLog(next)
        // Descriptions arrive one by one after an update or format migration. Otherwise nothing changes for hours.
        if (!next.updates.some((update) => awaitingSummary(update) && !update.failures)) delay = quietMs
      }
      timer = window.setTimeout(refresh, delay)
    }
    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [])
  return { log, error }
}
