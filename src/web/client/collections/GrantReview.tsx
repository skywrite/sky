import { Button, Modal, Checkbox } from '@mantine/core'
import { useEffect, useState } from 'react'
import {
  count,
  modes,
  type Review,
  type Selection,
  type Recipient,
  type Item,
} from '../../../service/handler/collections/types.ts'
import { errorText, request } from './api.ts'
import { DocumentRows } from './DocumentRows.tsx'
export function GrantReview({
  who,
  selection,
  recipient,
  agent,
  close,
  confirm,
  label,
  busy,
  error,
}: {
  who: string
  selection: Selection
  recipient?: Recipient
  agent: boolean
  close: () => void
  confirm: (revision: string, reviewed: Selection) => void
  label: string
  busy: boolean
  error?: string
}) {
  const [choices, choose] = useState(selection)
  const key = JSON.stringify({ ...choices, who: recipient })
  const [result, set] = useState<{ key: string; data: Review }>()
  const data = result?.data
  const pending = result?.key !== key

  const [issue, fail] = useState('')
  const [attempt, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    fail('')
    void request<Review>('review', JSON.parse(key), controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) set({ key, data })
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [key, attempt])
  function permissions(item: Item) {
    const hidden = choices.withheld?.includes(item.id)
    const files = [...item.transcripts, ...(item.files ?? []), ...(choices.recordings ? item.recordings : [])]
    if (!files.length || hidden) return null
    return (
      <div className="skc-permissions">
        {files.map((name) => {
          const original = item.files?.includes(name)
          const field = original ? 'allowFiles' : 'hideFiles'
          const list = choices[field] ?? []
          const matches = ([id, n]: [string, string]) => id === item.id && n === name
          const found = list.some(matches)
          return (
            <Checkbox
              key={name}
              disabled={busy}
              label={(item.recordings.includes(name) ? 'Playback · ' : '') + name}
              checked={original ? found : !found}
              onChange={() =>
                choose({
                  ...choices,
                  [field]: found ? list.filter((pair) => !matches(pair)) : [...list, [item.id, name]],
                })
              }
            />
          )
        })}
      </div>
    )
  }
  const transcripts = data?.items.reduce((n, d) => n + d.transcripts.length, 0) ?? 0
  const overlap = data ? data.groups.reduce((n, g) => n + g.count, 0) - data.items.length : 0
  const missing = data?.items.flatMap((d) => [...d.missing, ...(d.warnings ?? [])].map((f) => d.title + ' · ' + f))
  return (
    <Modal
      centered
      opened
      onClose={() => {
        if (!busy) close()
      }}
      title="Review access"
      size={690}
    >
      <div className="skc-dialog">
        {data && !issue ? (
          <>
            <p>
              <strong>{who}</strong> will get read-only access to <strong>{count(data.items.length)}</strong> and{' '}
              {count(transcripts, 'transcript file')}
              {data.items.some((i) => i.files?.length)
                ? ' · ' +
                  count(
                    data.items.reduce((n, i) => n + (i.files?.length ?? 0), 0),
                    'other file',
                  )
                : ''}
              .
            </p>
            <div>
              {data.groups.map((g) => (
                <div className="skc-pair" key={g.name}>
                  <strong>{g.name}</strong>
                  <small>{count(g.count)}</small>
                </div>
              ))}
              {overlap > 0 && <small>Documents in multiple collections are shared once.</small>}
            </div>
            <small>
              {modes[selection.mode]} ·{' '}
              {selection.recordings ? 'Recording playback allowed' : 'Recordings stay private'}
            </small>
            <small>
              {agent ? 'Documents sync when the agent is running. ' : ''}Edits to shared documents and selected files
              are included. New transcripts follow the document. Other new files require selection. Withholding a file
              leaves text already in the notes visible.
            </small>
            {!!missing?.length && (
              <p role="alert">
                These files are unavailable and won’t transfer. Check their attachments before sharing.{' '}
                {missing.join(', ')}
              </p>
            )}
            <div className="skc-picks">
              <DocumentRows
                rows={data.available.map(
                  (i) => data.items.find((d) => d.id === i.id) ?? { ...i, files: [], recordings: [], transcripts: [] },
                )}
                sharing={choices}
                checked={(id) => !choices.withheld?.includes(id)}
                toggle={(id) => {
                  if (busy) return
                  const list = choices.withheld ?? []
                  choose({ ...choices, withheld: list.includes(id) ? list.filter((k) => k !== id) : [...list, id] })
                }}
                permissions={(item) => permissions(data.available.find((d) => d.id === item.id) ?? item)}
              />
              {!!data.overlap?.length && (
                <details>
                  <summary>Also available through other collections · {data.overlap.length}</summary>
                  {data.overlap.map(({ item, collections }) => (
                    <p key={item.id}>
                      {item.title} · {collections.join(', ')} ·{' '}
                      {[...item.transcripts, ...(item.files ?? []), ...item.recordings].join(', ')}
                    </p>
                  ))}
                </details>
              )}
            </div>
            {!data.items.length && selection.mode === 'snapshot' && (
              <p>There are no current documents to share. Choose a different collection or include future matches.</p>
            )}
          </>
        ) : issue ? (
          <p role="alert">
            {issue}{' '}
            <Button
              onClick={() => {
                fail('')
                refresh((n) => n + 1)
              }}
            >
              Retry
            </Button>
          </p>
        ) : (
          <p>Checking documents…</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="sky-dialog-actions">
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={pending || !!issue || !data || (!data.items.length && selection.mode === 'snapshot')}
            loading={busy || (pending && !issue)}
            onClick={() => !pending && data && confirm(data.revision, choices)}
          >
            {label}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
