import { useEffect, useState } from 'react'
import type { Catalog, PolicyEdit } from '#lib/datasets/protocol.ts'
import { datasetRequest, message } from './api.ts'

export function useCatalog(location = '') {
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const reload = () => setRefresh((n) => n + 1)
  useEffect(() => {
    const controller = new AbortController()
    setBusy(true)
    setError('')
    datasetRequest<Catalog>('', undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setCatalog(data)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e))
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [refresh, location])
  async function edit(input: PolicyEdit) {
    setBusy(true)
    setError('')
    try {
      await datasetRequest('/access', input)
      reload()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return { catalog, error, busy, edit, reload }
}
export type AccessControl = Pick<ReturnType<typeof useCatalog>, 'edit' | 'busy'> & { catalog: Catalog }
