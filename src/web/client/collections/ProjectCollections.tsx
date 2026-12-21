import { Button, NativeSelect } from '@mantine/core'
import { useState, useEffect } from 'react'
import type { Evidence, Links, Overview } from '../../../service/handler/collections/types.ts'
import { request, errorText, view } from './api.ts'
import { CollectionEditor } from './CollectionEditor.tsx'
import { DocumentPreview } from './DocumentPreview.tsx'
import { EvidenceReview } from './EvidenceReview.tsx'
import './CollectionsMain.css'

export function ProjectCollections({ project, name }: { project: string; name: string }) {
  const [links, set] = useState<Links>()
  const [overview, load] = useState<Overview>()
  const [issue, fail] = useState('')
  const [busy, wait] = useState(false)
  const [revision, reload] = useState(0)
  const [creating, create] = useState(false)
  const [editing, edit] = useState(false)
  const primary = overview?.collections.find((c) => c.projectId === project)
  const [selected, choose] = useState('')
  const [preview, open] = useState<Evidence>()
  useEffect(() => {
    const old = document.title
    document.title = 'sky · ' + (editing ? 'Edit documents' : creating ? 'New collection' : 'Documents') + ' · ' + name
    return () => {
      document.title = old
    }
  }, [creating, editing, name])
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    void request<Overview>('', undefined, signal)
      .then(async (report) => {
        if (signal.aborted) return
        load(report)
        if (!report.guest) {
          const result = await request<Links>('project', { project }, signal)
          if (!signal.aborted) {
            set(result)
            fail('')
          }
        }
      })
      .catch((e) => {
        if (!signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [project, revision])
  async function link(id: string, remove = false) {
    wait(true)
    fail('')
    create(false)
    try {
      set(await request<Links>('project', { project, id, remove }))
      choose('')
      reload((n) => n + 1)
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  async function setup() {
    wait(true)
    fail('')
    try {
      await request('project/setup', { project, name })
      reload((n) => n + 1)
      edit(true)
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  if (editing && primary)
    return (
      <CollectionEditor
        collection={primary}
        project={name}
        origin={name}
        back={() => edit(false)}
        done={() => {
          edit(false)
          reload((n) => n + 1)
        }}
      />
    )
  if (creating)
    return <CollectionEditor project={name} origin={name} back={() => create(false)} done={(id) => void link(id)} />
  if (overview?.guest) return <p>Use the collections shared with this agent in its notebook.</p>
  const options = overview?.collections.filter((c) => !links?.some((l) => l.id === c.id)) ?? []
  return (
    <section className="skc-select">
      <h2>Project documents</h2>
      <p>
        {primary
          ? 'Add individual files or include other collections. Pin the versions you want Sky to use when you ask for a project review.'
          : 'Keep the documents for this project together. You can also link a collection with its own review history.'}
      </p>
      {issue && (
        <p role="alert">
          {issue} <Button onClick={() => reload((n) => n + 1)}>Retry</Button>
        </p>
      )}
      <div className="skc-actions">
        {links && (
          <Button variant="primary" disabled={busy} onClick={() => (primary ? edit(true) : void setup())}>
            {primary ? 'Manage documents' : 'Set up project documents'}
          </Button>
        )}
        {!primary && (
          <Button disabled={busy} onClick={() => create(true)}>
            Create collection
          </Button>
        )}
        <NativeSelect
          aria-label="Use existing collection"
          value={selected}
          disabled={busy || !options.length}
          data={[
            { value: '', label: 'Use existing collection' },
            ...options.map((c) => ({ value: c.id, label: c.name })),
          ]}
          onChange={(e) => choose(e.target.value)}
        />
        {selected && (
          <Button disabled={busy} onClick={() => void link(selected)}>
            Link collection
          </Button>
        )}
      </div>
      {!links && !issue && <p>Loading collections…</p>}
      {links?.map((record) => (
        <section className="skc-history" key={record.id}>
          <div className="skc-pair">
            <a href={view(record.id)} className="skc-link">
              {record.name} ↗
            </a>
            {primary?.id === record.id ? (
              <small>
                {primary.count} {primary.count === 1 ? 'document' : 'documents'} · Project collection
              </small>
            ) : (
              <button className="skc-link" disabled={busy} onClick={() => void link(record.id, true)}>
                Unlink
              </button>
            )}
          </div>
          {record.stale && <p role="alert">{record.stale}</p>}
          {record.gaps.map((g) => (
            <p role="alert" key={g}>
              {g}
            </p>
          ))}
          {record.changes && (
            <p>
              {record.changes.added.length} new · {record.changes.changed.length} revised ·{' '}
              {record.changes.removed.length} removed
            </p>
          )}
          {overview?.collections
            .filter((c) => c.id === record.id)
            .map((c) => (
              <EvidenceReview key={c.id} row={c} updated={() => reload((n) => n + 1)} />
            ))}
          {!!record.approved && (
            <>
              <small>
                Review {record.approved.version.slice(0, 12)} · {record.approved.created.slice(0, 10)}
              </small>
              {record.approved.sources.map((s) => (
                <button className="skc-line" key={s.sourceId} onClick={() => open(s)}>
                  <span>
                    {s.item.title}
                    <small>
                      Revision {s.revision.slice(0, 12)} · {s.coverage} · {s.inspected.length} of {s.locations.length}{' '}
                      inspected
                    </small>
                  </span>
                  <small>
                    {record.changes?.changed.some((p) => p.after.sourceId === s.sourceId)
                      ? 'Newer version'
                      : record.changes?.removed.some((p) => p.sourceId === s.sourceId)
                        ? 'Removed since review'
                        : 'Open'}
                  </small>
                </button>
              ))}
            </>
          )}
        </section>
      ))}
      {preview && (
        <DocumentPreview
          item={preview.item}
          revision={preview.revision}
          close={() => {
            open(undefined)
            reload((n) => n + 1)
          }}
        />
      )}
      {!!links?.length && (
        <button className="skc-link" disabled={busy} onClick={() => reload((n) => n + 1)}>
          Refresh evidence
        </button>
      )}
    </section>
  )
}
