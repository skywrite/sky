import { Button, NativeSelect, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { DatasetInfo, Page } from '#lib/datasets/protocol.ts'
import { datasetRequest, message } from './api.ts'
import { RecordEditor, type Editing } from './RecordEditor.tsx'

type Options = {
  sort?: string
  descending?: boolean
  filter?: { column: string; value: string }
  offset?: number
  revision?: string
}
export function DatasetRecords({
  dataset,
  history,
  reload,
}: {
  dataset: DatasetInfo
  history: boolean
  reload: () => void
}) {
  const [page, setPage] = useState<Page>()
  const [options, setOptions] = useState<Options>({})
  const [column, setColumn] = useState('')
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<{ edit: Editing; page: Page }>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { offset = 0, sort, descending, filter } = options
  useEffect(() => {
    const abort = new AbortController()
    setBusy(true)
    setError('')
    const { filter, ...fields } = options
    const query = history
      ? { op: 'describe', id: dataset.id }
      : {
          op: 'query',
          id: dataset.id,
          limit: 50,
          ...fields,
          ...(filter && { filters: [{ ...filter, op: 'contains' }] }),
        }
    datasetRequest<Page>('/execute', query, abort.signal)
      .then((data) => {
        if (abort.signal.aborted) return
        setPage(data)
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(message(e))
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false)
      })
    return () => abort.abort()
  }, [dataset.id, options, history])
  function refresh(text = '') {
    setEditing(undefined)
    setNotice(text)
    setColumn('')
    setSearch('')
    setOptions({})
    reload()
  }
  async function undo(changeId: string) {
    if (!window.confirm('Undo the last change to “' + dataset.name + '”?')) return
    setBusy(true)
    setNotice('')
    try {
      await datasetRequest('/undo', { id: dataset.id, changeId })
      refresh('Change undone.')
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  const blocked = busy || !!error || !!page?.warnings.length
  const field = column || page?.columns[0]?.name || ''
  return (
    <>
      <div className="sky-ds-line sky-ds-controls">
        {page && (
          <span>
            {page.total.toLocaleString()} {page.total === 1 ? 'row' : 'rows'}
            {page.from ? ' · ' + page.from + (page.through !== page.from ? ' – ' + page.through : '') : ''}
          </span>
        )}
        <Button variant="subtle" onClick={() => refresh()} disabled={busy}>
          Refresh
        </Button>
        {!history && page && (
          <>
            {dataset.access.schema !== 'off' && (
              <Button
                variant="secondary"
                disabled={blocked}
                onClick={() => setEditing({ edit: { op: 'schema' }, page })}
              >
                Add column
              </Button>
            )}
            <Button variant="primary" disabled={blocked} onClick={() => setEditing({ edit: { op: 'append' }, page })}>
              Add row
            </Button>
          </>
        )}
      </div>
      {busy && <p role="status">Loading {dataset.name}…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {page?.warnings.map((text, i) => (
        <p key={i} role="alert">
          {text}
        </p>
      ))}
      {page &&
        (history ? (
          <>
            <h2>Change History</h2>
            <p>Changes made through Datasets. You can undo the latest edit while the source is unchanged.</p>
            {!page.history?.length && <p>No changes recorded here yet.</p>}
            {page.history?.map((entry) => (
              <div className="sky-ds-line sky-ds-log" key={entry.id}>
                <strong>{entry.actor}</strong>
                <span>{entry.action}</span>
                <time dateTime={entry.at}>{entry.at.slice(0, 16).replace('T', ' ')} UTC</time>
                {entry.canUndo && (
                  <Button variant="secondary" disabled={blocked} onClick={() => void undo(entry.id)}>
                    Undo
                  </Button>
                )}
              </div>
            ))}
          </>
        ) : (
          <>
            {!!page.total && (
              <form
                className="sky-ds-line sky-ds-filter"
                onSubmit={(e) => {
                  e.preventDefault()
                  setOptions({ sort, descending, filter: search ? { column: field, value: search } : undefined })
                }}
              >
                <NativeSelect
                  aria-label="Filter column"
                  value={field}
                  onChange={(e) => setColumn(e.currentTarget.value)}
                  data={page.columns.map((c) => c.name)}
                />
                <TextInput
                  aria-label="Contains"
                  placeholder="Contains…"
                  value={search}
                  onChange={(e) => setSearch(e.currentTarget.value)}
                />
                <Button variant="secondary" type="submit">
                  Filter
                </Button>
                {filter && (
                  <Button
                    variant="subtle"
                    type="button"
                    onClick={() => {
                      setOptions({ sort, descending })
                      setSearch('')
                    }}
                  >
                    Clear filter
                  </Button>
                )}
              </form>
            )}
            <div className="sky-ds-table">
              <table aria-label={dataset.name}>
                <thead>
                  <tr>
                    {page.columns.map((c) => (
                      <th key={c.name} aria-sort={c.name !== sort ? 'none' : descending ? 'descending' : 'ascending'}>
                        <button
                          onClick={() =>
                            setOptions({ filter, sort: c.name, descending: c.name === sort ? !descending : false })
                          }
                        >
                          {c.name}
                          {c.name === sort ? (descending ? ' ↓' : ' ↑') : ''}
                          <small>
                            {c.type}
                            {c.unit ? ' · ' + c.unit : ''}
                          </small>
                        </button>
                      </th>
                    ))}
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {page.rows.map((row) => (
                    <tr key={row.key}>
                      {page.columns.map((c) => (
                        <td key={c.name}>{row.values[c.name] ?? '—'}</td>
                      ))}
                      <td>
                        <div className="sky-ds-line">
                          <Button
                            variant="subtle"
                            size="xs"
                            disabled={blocked}
                            onClick={() => setEditing({ edit: { op: 'update', row }, page })}
                          >
                            Edit
                          </Button>
                          <Button
                            variant="subtle"
                            size="xs"
                            color="red"
                            disabled={blocked}
                            onClick={() => setEditing({ edit: { op: 'delete', row }, page })}
                          >
                            Delete
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!page.rows.length && !busy && (
              <p>
                {!page.total
                  ? 'No records yet. Add a row to start collecting data.'
                  : 'No matching records. Clear the filter or refresh to see all rows.'}
              </p>
            )}
            {!!page.rows.length && (
              <div className="sky-ds-line sky-ds-pager">
                <span>
                  {offset + 1}–{offset + page.rows.length} of {page.matched.toLocaleString()}
                </span>
                {offset > 0 && (
                  <Button
                    variant="subtle"
                    disabled={busy}
                    onClick={() =>
                      setOptions({ ...options, offset: Math.max(0, offset - 50), revision: page.revision })
                    }
                  >
                    Previous
                  </Button>
                )}
                {page.next !== undefined && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => setOptions({ ...options, offset: page.next, revision: page.revision })}
                  >
                    Next
                  </Button>
                )}
              </div>
            )}
          </>
        ))}
      {editing && (
        <RecordEditor {...editing} close={() => setEditing(undefined)} saved={() => refresh('Changes saved.')} />
      )}
    </>
  )
}
