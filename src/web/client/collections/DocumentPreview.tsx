import { Button, Modal, TextInput } from '@mantine/core'
import { useEffect, useState, useRef } from 'react'
import type { Detail, Item } from '../../../service/handler/collections/types.ts'
import { findMatches, findPattern, paintMatches, clearMatches } from '../editor/find.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { request, errorText, meta } from './api.ts'

export function DocumentPreview({
  item,
  close,
  term = '',
  revision,
  location,
  permissions,
}: {
  item: Pick<Item, 'id' | 'title'>
  close: () => void
  term?: string
  revision?: string
  location?: number
  permissions?: Item
}) {
  const content = useRef<HTMLDivElement>(null)
  const [detail, set] = useState<Detail>()
  const [error, fail] = useState('')
  const [index, go] = useState(location ?? 0)
  const [filter, find] = useState(term)
  const [attempt, retry] = useState(0)
  const [copied, copy] = useState('')
  const title = detail?.item.title ?? item.title
  useEffect(() => {
    const prior = document.title
    document.title = 'sky · ' + title
    return () => {
      document.title = prior
    }
  }, [title])
  useEffect(() => {
    const controller = new AbortController()
    fail('')
    void request<Detail>('document', { id: item.id, revision, reprocess: !!attempt && !revision }, controller.signal)
      .then((d) => {
        if (controller.signal.aborted) return
        const parts = [...d.sections, ...d.files.flatMap((f) => f.parts)]
        const hit = term ? parts.findIndex((p) => p.text.toLowerCase().includes(term.toLowerCase())) : -1
        if (location !== undefined && !parts[location]) {
          set(undefined)
          fail(
            'This citation has no matching passage in this revision. Check the link or open the collection to locate the source.',
          )
          return
        }
        go(location ?? Math.max(0, hit))
        set(d)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [item.id, revision, term, location, attempt])
  const parts = [
    ...(detail?.sections ?? []).map((p) => ({ ...p, name: '' })),
    ...(detail?.files ?? []).flatMap((f) => f.parts.map((p) => ({ ...p, name: f.name }))),
  ]
  const allowed = (name: string) =>
    !name || !permissions || permissions.transcripts.includes(name) || permissions.files?.includes(name)
  const options = parts.map((p, i) => ({ ...p, i })).filter((p) => allowed(p.name))
  const current = options.find((p) => p.i === index) ?? options[0]
  const hits = options.filter((p) => p.text.toLowerCase().includes(filter.trim().toLowerCase()))
  const at = hits.findIndex((p) => p.i === current?.i)
  const inspected = detail?.inspected ?? []
  const read = !!current && inspected.includes(current.i)
  useEffect(() => {
    const root = content.current
    const pattern = findPattern(filter, { wholeWord: false, matchCase: false })
    if (!root || !pattern || !detail) return
    const matches = findMatches(root, pattern)
    if (!matches.length) return
    paintMatches(matches, 0)
    const frame = requestAnimationFrame(() =>
      matches[0].range.startContainer.parentElement?.scrollIntoView({ block: 'nearest' }),
    )
    return () => {
      cancelAnimationFrame(frame)
      clearMatches()
    }
  }, [detail, filter, current?.i])
  async function mark() {
    if (!detail || !current) return
    try {
      const inspected = await request<number[]>('inspect', {
        id: item.id,
        revision: detail.revision,
        index: current.i,
        read: !read,
      })
      set({ ...detail, inspected })
    } catch (e) {
      fail(errorText(e))
    }
  }
  async function cite() {
    if (!detail || !current) return
    try {
      await request('cite', { id: item.id, revision: detail.revision })
      const url = new URL('/collections', window.location.origin)
      url.search = new URLSearchParams({
        source: item.id,
        revision: detail.revision,
        part: String(current.i),
      }).toString()
      try {
        await navigator.clipboard.writeText(url.href)
        copy('Citation copied')
      } catch {
        copy(url.href)
      }
    } catch (e) {
      fail(errorText(e))
    }
  }
  return (
    <Modal
      centered
      opened
      onClose={close}
      title={title}
      size={760}
      closeButtonProps={{ 'aria-label': 'Close document' }}
    >
      <div className="skc-dialog">
        {error && (
          <p role="alert">
            {error} <Button onClick={() => retry((n) => n + 1)}>Retry</Button>
          </p>
        )}
        {detail ? (
          <>
            <div className="skc-pair">
              <small>
                {meta(permissions ?? detail.item)} · Revision {detail.revision.slice(0, 12)}
              </small>
              {!permissions && (
                <a href={detail.item.href} target="_blank" rel="noreferrer">
                  Open original ↗
                </a>
              )}
            </div>
            {!permissions && (
              <>
                {detail.item.missing.map((name) => (
                  <p key={name} role="alert">
                    {name} is unavailable. Locate or replace the attachment in the original.
                  </p>
                ))}
                {detail.item.warnings?.map((t) => (
                  <p key={t} role="alert">
                    {t}
                  </p>
                ))}
                {!revision && (
                  <div className="skc-actions">
                    <a className="skc-link" href={'/collections?document=' + encodeURIComponent(item.id)}>
                      Manage collections
                    </a>
                    <button className="skc-link" onClick={() => retry((n) => n + 1)}>
                      Reprocess files
                    </button>
                  </div>
                )}
              </>
            )}
            {!revision &&
              (permissions ?? detail.item).recordings.map((name) => (
                <details key={name}>
                  <summary>Play recording · {name}</summary>
                  <video
                    controls
                    preload="none"
                    aria-label={name}
                    style={{ width: '100%', maxHeight: '44vh' }}
                    src={
                      '/collections/_api/recording?' +
                      new URLSearchParams({ id: item.id, revision: detail.revision, name })
                    }
                  />
                </details>
              ))}
            {detail.files
              .filter((f) => allowed(f.name))
              .map((file) => {
                const issues = file.parts.filter((p) => p.issue)
                return (
                  <div key={file.name}>
                    <div className="skc-pair">
                      <button
                        className="skc-link"
                        onClick={() => {
                          go(parts.findIndex((p) => p.name === file.name))
                          find('')
                        }}
                      >
                        {detail.item.transcripts.includes(file.name) ? 'Transcript · ' : ''}
                        {file.name}
                      </button>
                      <a
                        download
                        href={
                          '/collections/_api/original?' +
                          new URLSearchParams({ id: item.id, revision: detail.revision, name: file.name })
                        }
                      >
                        Download original
                      </a>
                    </div>
                    {!!issues.length && (
                      <details className="skc-warning">
                        <summary>Partial coverage · {issues.length} to check</summary>
                        {issues.map((p, i) => (
                          <p key={i}>
                            {p.label} · {p.issue}
                          </p>
                        ))}
                      </details>
                    )}
                  </div>
                )
              })}
            {current && (
              <>
                <div className="skc-reader">
                  <TextInput
                    aria-label="Find a passage"
                    placeholder="Find in all sections and files…"
                    value={filter}
                    onChange={(e) => {
                      const q = e.target.value
                      find(q)
                      const hit = options.find((p) => p.text.toLowerCase().includes(q.trim().toLowerCase()))
                      if (hit) go(hit.i)
                    }}
                  />
                  <select
                    aria-label="Go to passage"
                    value={current.i}
                    onChange={(e) => {
                      go(Number(e.target.value))
                      find('')
                    }}
                  >
                    {options.map((p) => (
                      <option key={p.i} value={p.i}>
                        {inspected.includes(p.i) ? '✓ ' : ''}
                        {[p.name, p.label].filter(Boolean).join(' · ')}
                      </option>
                    ))}
                  </select>
                  <div className="skc-pair">
                    <Button size="sm" disabled={at < 1} onClick={() => go(hits[at - 1].i)}>
                      Previous
                    </Button>
                    <small>
                      {at + 1} of {hits.length}
                      {filter ? ' matches' : ''}
                    </small>
                    <Button size="sm" disabled={at + 1 >= hits.length} onClick={() => go(hits[at + 1].i)}>
                      Next
                    </Button>
                  </div>
                </div>
                {!permissions && (
                  <div className="skc-actions">
                    <button className="skc-link" disabled={!current.text.trim()} onClick={() => void mark()}>
                      {read ? 'Mark unread' : 'Mark inspected'}
                    </button>
                    <small>
                      {inspected.length} inspected · {Math.max(0, parts.length - inspected.length)} unread
                    </small>
                    <button
                      className="skc-link"
                      onClick={() => {
                        copy('')
                        void cite()
                      }}
                    >
                      Copy citation
                    </button>
                    {copied.startsWith('http') ? (
                      <input readOnly value={copied} onFocus={(e) => e.target.select()} />
                    ) : (
                      <small role="status">{copied}</small>
                    )}
                  </div>
                )}
                <div ref={content}>
                  {current.issue && <p role="alert">{current.issue}</p>}
                  {current.name ? (
                    <pre>{current.text}</pre>
                  ) : (
                    <RenderedHtml className="skc-body" html={renderStatic(current.text)} />
                  )}
                </div>
              </>
            )}
          </>
        ) : (
          !error && <p>Opening document…</p>
        )}
      </div>
    </Modal>
  )
}
