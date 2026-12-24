import { Button, Modal, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { Audit, Detail, Evidence, History, Summary } from '../../../service/handler/collections/types.ts'
import { errorText, request } from './api.ts'
import { DocumentPreview } from './DocumentPreview.tsx'

function compareParts(d: Detail) {
  const entries = [
    ...d.sections,
    ...d.files.flatMap((f) => f.parts.map((p) => ({ ...p, label: f.name + ' · ' + p.label }))),
  ]
  return entries.map((p) => [p.label, p.text, p.issue].filter(Boolean).join('\n'))
}
function Compare({ pair, close }: { pair: History['changes']['changed'][number]; close: () => void }) {
  const [data, set] = useState<Detail[]>()
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const title = document.title
    document.title = 'sky · Compare · ' + pair.after.item.title
    void Promise.all(
      [pair.before, pair.after].map((s) =>
        request<Detail>('document', { id: s.item.id, revision: s.revision }, controller.signal),
      ),
    )
      .then(set)
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => {
      controller.abort()
      document.title = title
    }
  }, [pair])
  const [a, b] = data?.map(compareParts) ?? [[], []]
  const diff = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i).filter((i) => a[i] !== b[i])
  return (
    <Modal opened centered onClose={close} title={'Compare · ' + pair.after.item.title} size={820}>
      <div className="skc-dialog">
        {error ? (
          <p role="alert">{error}</p>
        ) : !data ? (
          <p>Loading revisions…</p>
        ) : (
          <>
            <small>
              {pair.before.revision.slice(0, 12)} → {pair.after.revision.slice(0, 12)}
            </small>
            {!diff.length && <p>Readable text is unchanged. Check the original files and document metadata.</p>}
            {diff.map((i) => (
              <div key={i}>
                {a[i] && (
                  <>
                    <strong>Previous</strong>
                    <pre>
                      <del>{a[i]}</del>
                    </pre>
                  </>
                )}
                {b[i] && (
                  <>
                    <strong>Current</strong>
                    <pre>
                      <ins>{b[i]}</ins>
                    </pre>
                  </>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </Modal>
  )
}

export function EvidenceReview({ row, updated }: { row: Pick<Summary, 'id'>; updated?: () => void }) {
  const [history, show] = useState<History>()
  const [events, set] = useState<Audit[]>([])
  const [issue, fail] = useState('')
  const [preview, open] = useState<Evidence>()
  const [compare, choose] = useState<History['changes']['changed'][number]>()
  const [gap, type] = useState('')
  const [waiting, wait] = useState(false)
  const [version, reload] = useState(0)
  const [expanded, expand] = useState(false)
  const id = row.id
  useEffect(() => {
    if (!expanded) return
    const controller = new AbortController()
    void Promise.all([
      request<History>('history', { id }, controller.signal),
      request<Audit[]>('audit', { id }, controller.signal),
    ])
      .then(([report, events]) => {
        if (!controller.signal.aborted) {
          show(report)
          set(events)
          fail('')
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [row, id, version, expanded])
  async function update(action: string, input: object) {
    wait(true)
    fail('')
    try {
      if (action === 'history') show(await request<History>('history', { id, ...input }))
      else {
        await request(action, { id, ...input })
        type('')
        reload((v) => v + 1)
      }
      updated?.()
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  const last = history?.editions.at(-1)
  const changes = history?.changes
  function source(s: Evidence, prefix: string, previous?: Evidence) {
    return (
      <div className="skc-line" key={s.sourceId}>
        <span>
          <button className="skc-link" onClick={() => open(s)}>
            {s.item.title}
          </button>
          <small>
            {prefix} · {s.revision.slice(0, 12)} · {s.inspected.length} of {s.locations.length} inspected
          </small>
          {s.issues.map((issue, i) => (
            <small className="skc-warning" key={i}>
              {issue}
            </small>
          ))}
        </span>
        {previous && (
          <Button size="sm" onClick={() => choose({ before: previous, after: s })}>
            Compare
          </Button>
        )}
      </div>
    )
  }
  return (
    <details className="skc-history" open={expanded} onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>Review changes and access history</summary>
      <p>
        Pin a fixed copy of the current documents and readable files for project evidence. Recording playback stays
        live. Sharing is managed separately.
      </p>
      {issue && (
        <p role="alert">
          {issue} <Button onClick={() => reload((v) => v + 1)}>Retry</Button>
        </p>
      )}
      {!history && !issue && <p>Checking sources…</p>}
      {history && changes && (
        <>
          {history.stale && <p role="alert">{history.stale}</p>}
          <div className="skc-pair">
            <strong>{last ? 'Since last review' : 'First review'}</strong>
            <button className="skc-link" disabled={waiting} onClick={() => void update('history', { refresh: true })}>
              Refresh
            </button>
          </div>
          <p>
            {changes.added.length} added · {changes.changed.length} revised · {changes.removed.length} removed
          </p>
          {changes.changed.map((p) => source(p.after, 'New revision', p.before))}
          {changes.removed.map((s) => source(s, 'Removed · pinned copy'))}
          {changes.added.map((s) => source(s, 'Added'))}
          {last && (
            <details>
              <summary>Current Coverage</summary>
              {history.current.sources.map((s) => source(s, s.coverage))}
            </details>
          )}
          <div className="skc-changes">
            {history.gaps.map((label) => (
              <div className="skc-pair" key={label}>
                <span className="skc-warning">{label}</span>
                {!label.startsWith('Missing · ') && (
                  <button className="skc-link" onClick={() => void update('gap', { label, remove: true })}>
                    Resolved
                  </button>
                )}
              </div>
            ))}
            <form
              className="skc-follow"
              onSubmit={(e) => {
                e.preventDefault()
                if (gap.trim()) void update('gap', { label: gap, remove: false })
              }}
            >
              <TextInput
                aria-label="Missing evidence"
                placeholder="Missing source and affected decision"
                value={gap}
                maxLength={240}
                onChange={(e) => type(e.target.value)}
              />
              <Button type="submit" disabled={waiting || !gap.trim()}>
                Flag gap
              </Button>
            </form>
          </div>
          <div className="skc-actions">
            <Button
              variant="primary"
              disabled={waiting || !!history.stale || history.current.version === last?.version}
              onClick={() => void update('history', { approve: history.current.version })}
            >
              Approve and pin versions
            </Button>
            {last && (
              <small>
                Approved · {last.created.slice(0, 10)} · {last.version.slice(0, 12)}
              </small>
            )}
          </div>
          {history.editions
            .slice()
            .reverse()
            .map((edition, i) => (
              <details key={edition.version + edition.created}>
                <summary>
                  Review {history.editions.length - i} · {edition.created.slice(0, 10)} · {edition.sources.length}{' '}
                  {edition.sources.length === 1 ? 'source' : 'sources'}
                </summary>
                {edition.sources.map((s) => {
                  const live = history.current.sources.find((n) => n.sourceId === s.sourceId)
                  return source(
                    s,
                    !live ? 'Removed' : live.revision === s.revision ? 'Pinned' : 'Pinned · newer revision available',
                  )
                })}
              </details>
            ))}
        </>
      )}
      <h2>Access History</h2>
      {!events.length && <p>No recorded sharing changes.</p>}
      {events.map((event, i) => (
        <details key={i}>
          <summary>
            {event.at.slice(0, 16)} · {event.action} · {event.name}
          </summary>
          {event.titles.map((title, j) => (
            <p key={j}>
              {title} · {event.revisions[j]?.slice(0, 12)}
            </p>
          ))}
        </details>
      ))}
      {preview && (
        <DocumentPreview
          item={preview.item}
          revision={preview.revision}
          close={() => {
            open(undefined)
            reload((v) => v + 1)
            updated?.()
          }}
        />
      )}
      {compare && <Compare pair={compare} close={() => choose(undefined)} />}
    </details>
  )
}
