import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import { count, type Overview } from '../../../service/handler/collections/types.ts'
import { request, errorText, library, sharing, view, type Go } from './api.ts'
import { CollectionEditor } from './CollectionEditor.tsx'
import { CollectionPage } from './CollectionPage.tsx'
import { Connections } from './Connections.tsx'
import { DocumentCollections } from './DocumentCollections.tsx'
import { DocumentPreview } from './DocumentPreview.tsx'
import { EvidenceReview } from './EvidenceReview.tsx'
import { ShareCollections } from './ShareCollections.tsx'
import './CollectionsMain.css'

export function CollectionsMain({ path, search, navigate }: { path: string; search: string; navigate: Go }) {
  const [report, load] = useState<Overview>()
  const [issue, fail] = useState('')
  const [version, reload] = useState(0)
  const refresh = () => reload((n) => n + 1)
  const [, , mode, key] = path.split('/')
  const row = report?.collections.find((c) => encodeURIComponent(c.id) === key)
  const params = new URLSearchParams(search)
  const missingId = key ? new URLSearchParams('id=' + key).get('id') : null
  const title =
    mode === 'new'
      ? 'New Collection'
      : mode === 'connections'
        ? 'Connections'
        : mode === 'share'
          ? 'Share Collections'
          : row
            ? (mode === 'edit' ? 'Edit ' : '') + row.name
            : 'Collections'
  useEffect(() => {
    document.title = 'sky · ' + title
  }, [title])
  useEffect(() => {
    const controller = new AbortController()
    async function read() {
      try {
        const result = await request<Overview>('', undefined, controller.signal)
        if (!controller.signal.aborted) {
          load(result)
          fail('')
        }
      } catch (e) {
        if (!controller.signal.aborted) fail(errorText(e))
      }
    }
    void read()
    const timer =
      !mode || mode === 'view' || mode === 'connections'
        ? window.setInterval(() => {
            if (document.visibilityState === 'visible') void read()
          }, 15000)
        : undefined
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [version, mode])
  const create = (
    <Button
      variant={!report?.collections.length || report.guest ? 'primary' : undefined}
      onClick={() => navigate(library + '/new')}
    >
      New collection
    </Button>
  )
  return (
    <main className="sky-main">
      <div className="sky-scroll sky-collections">
        <div className="skc-inner">
          {issue && (
            <p role="alert">
              {issue} <Button onClick={refresh}>Retry</Button>
            </p>
          )}
          {report?.problems.map((message) => (
            <p role="alert" key={message}>
              {message}
            </p>
          ))}
          {!mode && params.get('source') && (
            <DocumentPreview
              key={search}
              item={{ id: params.get('source')!, title: 'Collection citation' }}
              revision={params.get('revision') ?? undefined}
              location={Number(params.get('part') ?? 0)}
              close={() => navigate(library)}
            />
          )}
          {!mode && params.get('document') && report ? (
            <DocumentCollections
              key={search}
              id={params.get('document')!}
              rows={report.collections}
              navigate={navigate}
            />
          ) : mode === 'new' ? (
            <CollectionEditor
              key={search}
              params={params}
              back={() => navigate(library)}
              done={(id) => navigate(view(id))}
            />
          ) : !report ? (
            !issue && <p role="status">Loading collections…</p>
          ) : mode === 'connections' && !report.guest ? (
            <Connections rows={report.collections} navigate={navigate} refresh={refresh} />
          ) : mode === 'share' && !report.guest ? (
            <ShareCollections rows={report.collections} params={params} navigate={navigate} />
          ) : mode && mode !== 'share' ? (
            !row ? (
              <>
                <p>
                  Collection unavailable.{' '}
                  <button className="skc-link" onClick={() => navigate(library)}>
                    All Collections
                  </button>
                </p>
                {!report.guest && missingId && report.problems.length > 0 && <EvidenceReview row={{ id: missingId }} />}
              </>
            ) : mode === 'edit' ? (
              <CollectionEditor
                key={row.id + search}
                collection={row}
                params={params}
                back={() => navigate(view(row.id))}
                done={(id) => navigate(view(id))}
              />
            ) : (
              <CollectionPage key={row.revision} row={row} navigate={navigate} guest={report.guest} refresh={refresh} />
            )
          ) : (
            <>
              <div className="skc-title skc-pair">
                <h1>Collections</h1>
                {!!report.collections.length && (
                  <div className="skc-actions">
                    {!report.guest && (
                      <button className="skc-link" onClick={() => navigate(library + '/connections')}>
                        Connections
                      </button>
                    )}
                    {create}
                    {!report.guest && (
                      <Button variant="primary" onClick={() => navigate(sharing())}>
                        Share collections
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {!report.collections.length ? (
                <div className="skc-empty">
                  <h2>Create your first collection</h2>
                  <p>
                    Save a search or pick documents{' '}
                    {report.guest ? 'from your notebook.' : 'to share with a connection or agent.'}
                  </p>
                  {create}
                </div>
              ) : (
                report.collections.map((c) => {
                  const pending = c.access.reduce((n, g) => n + g.pending.length, 0)
                  return (
                    <div className="skc-listing" key={c.id}>
                      <button className="skc-line" onClick={() => navigate(view(c.id))}>
                        <span>
                          <strong>{c.name}</strong>
                          <small>
                            {count(c.count)} ·{' '}
                            {c.access.length ? 'Shared with ' + c.access.map((g) => g.name).join(', ') : 'Private'}
                          </small>
                        </span>
                        {pending > 0 && <small className="skc-review">Review additions · {pending}</small>}
                      </button>
                      {!report.guest && (
                        <button
                          className="skc-link"
                          aria-label={'Share ' + c.name}
                          onClick={() => navigate(sharing(c.id))}
                        >
                          Share
                        </button>
                      )}
                    </div>
                  )
                })
              )}
            </>
          )}
        </div>
      </div>
    </main>
  )
}
