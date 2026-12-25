import { Checkbox, Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import {
  count,
  modes,
  type Overview,
  type Selection,
  type Summary,
  type Mode,
} from '../../../service/handler/collections/types.ts'
import { errorText, request } from './api.ts'
import { CollectionEditor } from './CollectionEditor.tsx'
import { FilterIcon } from './FilterIcon.tsx'

export function CollectionSelection({
  value,
  change,
  initial,
  who,
  context,
}: {
  value: Selection
  change: (selection: Selection) => void
  initial?: Summary[]
  who?: string
  context?: string
}) {
  const [rows, set] = useState(initial)
  const [creating, create] = useState(false)
  const [draft, seed] = useState<URLSearchParams>()
  const [suggestions, offer] = useState<{ kind: string; label: string; count: number }[]>([])
  useEffect(() => {
    if (!context) return
    const controller = new AbortController()
    void request<typeof suggestions>('suggest', { q: context.slice(0, 16000) }, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) offer(items)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [context])
  const words = (s: string) =>
    new Set(
      (s.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [])
        .filter(
          (t) =>
            !['the', 'and', 'for', 'our', 'from', 'with', 'all', 'will', 'this', 'your', 'that', 'are'].includes(t),
        )
        .map((t) => t.replace(/s$/, '')),
    )
  const topics = words(context ?? '')
  const recommended =
    rows
      ?.map((c) => ({
        c,
        hits: [...words([c.name, c.description, ...c.rules.map((r) => r[1])].join(' '))].filter((w) => topics.has(w)),
      }))
      .filter((r) => r.hits.length)
      .sort((a, b) => b.hits.length - a.hits.length)
      .slice(0, 3) ?? []
  const [issue, fail] = useState('')
  const [revision, reload] = useState(0)
  useEffect(() => {
    if (initial && !revision) return
    const controller = new AbortController()
    void request<Overview>('', undefined, controller.signal)
      .then((report) => {
        set(report.collections)
        fail(report.problems.join(' '))
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [revision, initial])
  useEffect(() => {
    if (!creating) return
    const title = document.title
    document.title = 'sky · New Collection'
    return () => {
      document.title = title
    }
  }, [creating])
  if (creating)
    return (
      <div className="skc-nested">
        <CollectionEditor
          params={draft}
          back={() => {
            create(false)
            seed(undefined)
          }}
          origin={who ? 'Share with ' + who : 'Share Collections'}
          done={(id) => {
            change({ ...value, ids: [...value.ids, id] })
            seed(undefined)
            reload((n) => n + 1)
            create(false)
          }}
        />
      </div>
    )
  return (
    <section className="skc-select">
      <div className="skc-pair skc-head">
        <h2>Collections</h2>
        <button type="button" className="skc-link" onClick={() => create(true)}>
          <FilterIcon name="plus" />
          New collection
        </button>
      </div>
      {context && (
        <div className="skc-suggest">
          <p>
            {recommended.length
              ? 'Suggested for these responsibilities. Select only what the agent needs.'
              : 'Build a collection around these responsibilities.'}
          </p>
          <div className="skc-actions">
            {suggestions.length ? (
              suggestions.map((s) => (
                <button
                  type="button"
                  key={s.kind + s.label}
                  className="skc-link"
                  onClick={() => {
                    seed(
                      new URLSearchParams(
                        s.kind === 'channel' ? { describe: 'Slack posts in ' + s.label } : { [s.kind]: s.label },
                      ),
                    )
                    create(true)
                  }}
                >
                  Build from {s.label} · {s.count}
                </button>
              ))
            ) : (
              <button
                type="button"
                className="skc-link"
                onClick={() => {
                  seed(new URLSearchParams({ q: context.split(/[.\n]/)[0].slice(0, 300) }))
                  create(true)
                }}
              >
                Start from the agent brief
              </button>
            )}
          </div>
        </div>
      )}
      {issue && (
        <p role="alert">
          {issue} <Button onClick={() => reload((n) => n + 1)}>Retry</Button>
        </p>
      )}
      {rows?.length === 0 && <p>Create a collection to share documents with this {initial ? 'recipient' : 'agent'}.</p>}
      {[...recommended.map((r) => r.c), ...(rows ?? []).filter((c) => !recommended.some((r) => r.c === c))].map((c) => (
        <label className="skc-choice" key={c.id}>
          <Checkbox
            color="var(--sky-action-primary)"
            radius={6}
            aria-label={c.name}
            checked={value.ids.includes(c.id)}
            onChange={() =>
              change({
                ...value,
                ids: value.ids.includes(c.id) ? value.ids.filter((id) => id !== c.id) : [...value.ids, c.id],
              })
            }
          />
          <span>
            <strong>{c.name}</strong>
            {recommended.some((r) => r.c === c) && (
              <small>Suggested · {recommended.find((r) => r.c === c)?.hits.join(', ')}</small>
            )}
            {c.description && <small>{c.description}</small>}
          </span>
          <small>{count(c.count)}</small>
        </label>
      ))}
      {value.ids.length > 0 && (
        <div className="skc-settings">
          <label>
            Future additions{' '}
            <select
              aria-label="Future additions"
              value={value.mode}
              onChange={(e) => change({ ...value, mode: e.target.value as Mode })}
            >
              {Object.entries(modes).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Checkbox
            label="Allow playback of recordings"
            checked={value.recordings}
            onChange={(e) => change({ ...value, recordings: e.currentTarget.checked })}
            radius={6}
            color="var(--sky-action-primary)"
          />
          <small>
            Review documents and attached files before sharing. Recordings stay on your Sky. Current documents can
            receive revisions in every mode.
          </small>
        </div>
      )}
    </section>
  )
}
