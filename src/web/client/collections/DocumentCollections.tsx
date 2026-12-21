import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { Summary, Detail } from '../../../service/handler/collections/types.ts'
import { type Go, library, request, errorText } from './api.ts'
export function DocumentCollections({ id, rows, navigate }: { id: string; rows: Summary[]; navigate: Go }) {
  const [title, set] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void request<Detail>('document', { id }, controller.signal)
      .then((d) => set(d.item.title))
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [id])
  useEffect(() => {
    document.title = 'sky · Collections' + (title ? ' · ' + title : '')
  }, [title])
  return (
    <>
      <button className="skc-link" onClick={() => navigate(library)}>
        All collections
      </button>
      <h1>{title || 'Document collections'}</h1>
      {error && <p role="alert">{error}</p>}
      {title && (
        <>
          <p>
            Choose a collection and review the change before saving. Manual choices stay in place when matches refresh.
          </p>
          <Button onClick={() => navigate(library + '/new?include=' + encodeURIComponent(id))}>
            New collection with this document
          </Button>
          {rows.map((c) => {
            const edit = library + '/edit/' + encodeURIComponent(c.id)
            return (
              <div className="skc-pair skc-head" key={c.id}>
                <span>
                  {c.name}
                  <small>
                    {c.exclude.includes(id) ? ' · Excluded' : c.include.includes(id) ? ' · Added manually' : ''}
                  </small>
                </span>
                <div className="skc-actions">
                  <Button
                    disabled={c.include.includes(id) && !c.exclude.includes(id)}
                    onClick={() => navigate(edit + '?include=' + encodeURIComponent(id))}
                  >
                    Add
                  </Button>
                  <Button
                    disabled={c.exclude.includes(id)}
                    onClick={() => navigate(edit + '?exclude=' + encodeURIComponent(id))}
                  >
                    Exclude
                  </Button>
                </div>
              </div>
            )
          })}
        </>
      )}
    </>
  )
}
