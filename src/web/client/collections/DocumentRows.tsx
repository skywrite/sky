import { Checkbox } from '@mantine/core'
import { useState } from 'react'
import { kindLabel, type Item } from '../../../service/handler/collections/types.ts'
import { meta } from './api.ts'
import { DocumentPreview } from './DocumentPreview.tsx'
function Highlight({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.toLowerCase())
  if (!q || i === -1) return text
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  )
}
export function DocumentRows({
  rows,
  term = '',
  checked,
  toggle,
  sharing,
  permissions,
}: {
  rows: Item[]
  term?: string
  checked?: (id: string) => boolean
  toggle?: (id: string) => void
  sharing?: { recordings: boolean }
  permissions?: (item: Item) => import('react').ReactNode
}) {
  const [preview, set] = useState<{ item: Item; term: string }>()
  const groups = new Map<string, Item[]>()
  const repeats = new Map<string, number>()
  for (const row of rows) {
    const key = row.copyGroup ?? row.id
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
    repeats.set(row.title, (repeats.get(row.title) ?? 0) + 1)
  }
  const render = (d: Item) => (
    <div key={d.id}>
      <div className="skc-row">
        {checked && (
          <Checkbox
            color="var(--sky-action-primary)"
            radius={6}
            aria-label={d.title}
            checked={checked(d.id)}
            onChange={() => toggle?.(d.id)}
          />
        )}
        <button className="skc-doc" type="button" onClick={() => set({ item: d, term })}>
          <span>
            <strong>
              <Highlight text={d.title} q={term} />
            </strong>
            {(d.edition || (repeats.get(d.title) ?? 0) > 1) && (
              <small>
                {d.edition ? 'Version ' + d.edition : 'Revision ' + d.revision?.slice(0, 10)} · {d.id.split('/').at(-1)}
              </small>
            )}
            {d.reason && !sharing && <small className="skc-reason">{d.reason}</small>}
            {sharing &&
              !permissions &&
              (!!d.files?.length || d.transcripts.length > 0 || (sharing.recordings && d.recordings.length > 0)) && (
                <small>
                  {[...(d.files ?? []), ...d.transcripts, ...(sharing.recordings ? d.recordings : [])].join(' · ')}
                </small>
              )}
            {d.text && (
              <small>
                <Highlight text={d.text} q={term} />
              </small>
            )}
          </span>
          <span className="skc-meta">
            {kindLabel(d.kind)}
            <small>{sharing ? d.date : meta(d)}</small>
          </span>
        </button>
      </div>
      {permissions?.(d)}
    </div>
  )
  return (
    <>
      {groups.size > 0 && (
        <div className="skc-rows">
          {[...groups].map(([key, group]) =>
            group.length === 1 ? (
              render(group[0])
            ) : (
              <details key={key} open={!!sharing}>
                <summary>
                  {group[0].title} · {group.length} identical copies
                </summary>
                {group.map(render)}
              </details>
            ),
          )}
        </div>
      )}
      {preview && (
        <DocumentPreview
          permissions={sharing ? preview.item : undefined}
          item={preview.item}
          term={preview.term}
          close={() => set(undefined)}
        />
      )}
    </>
  )
}
