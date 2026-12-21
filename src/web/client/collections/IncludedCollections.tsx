import { MultiSelect } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { Overview } from '../../../service/handler/collections/types.ts'
import { count } from '../../../service/handler/collections/types.ts'
import { errorText, request } from './api.ts'

export function IncludedCollections({
  parent,
  value,
  change,
  disabled,
}: {
  parent?: string
  value: string[]
  change: (ids: string[]) => void
  disabled?: boolean
}) {
  const [overview, set] = useState<Overview>()
  const [issue, fail] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void request<Overview>('', undefined, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) {
          set(report)
          fail('')
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [attempt])
  if (issue)
    return (
      <p role="alert">
        {issue}{' '}
        <button className="skc-link" onClick={() => retry((n) => n + 1)}>
          Retry
        </button>
      </p>
    )
  if (!overview || overview.guest) return null
  const excluded = new Set([parent])
  // Remove the parent and every collection that contains it.
  if (parent)
    for (let size = 0; size !== excluded.size;) {
      size = excluded.size
      for (const c of overview.collections) if (c.children?.some((id) => excluded.has(id))) excluded.add(c.id)
    }
  const data = overview.collections
    .filter((c) => !excluded.has(c.id))
    .map((c) => ({
      value: c.id,
      label: c.name + ' · ' + count(c.count),
    }))
  if (!data.length && !value.length) return null
  return (
    <MultiSelect
      label="Include collections"
      placeholder={value.length ? undefined : 'Find a collection'}
      searchable
      hidePickedOptions
      maxValues={200}
      nothingFoundMessage="No more matching collections"
      data={data}
      value={value}
      disabled={disabled}
      onChange={change}
      description={
        value.length ? 'Documents stay up to date. Each collection keeps its own sharing settings.' : undefined
      }
    />
  )
}
