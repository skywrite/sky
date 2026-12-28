import { Button, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import { inPlace } from '../shell/inPlace.ts'
import { ownerName, providerName } from './api.ts'
import { DatasetAccess } from './DatasetAccess.tsx'
import { DatasetRecords } from './DatasetRecords.tsx'
import { NewDataset } from './NewDataset.tsx'
import { datasetHref, type DatasetRoute } from './routes.ts'
import { useCatalog } from './useCatalog.ts'
import './DatasetsMain.css'

const tabs = { records: 'Records', access: 'Access', history: 'History' }
export function DatasetsMain({ route, navigate }: { route: DatasetRoute; navigate: (path: string) => void }) {
  const [search, setSearch] = useState('')
  const id = route.kind === 'detail' ? route.id : ''
  const { catalog, error, edit, busy, reload } = useCatalog(id)
  const dataset = catalog?.datasets.find((d) => d.id === id)
  const title = route.kind === 'new' ? 'New Dataset' : (dataset?.name ?? 'Datasets')
  const subtitle = route.kind === 'detail' && route.tab !== 'records' ? tabs[route.tab] : ''
  useEffect(() => {
    document.title = ['sky', subtitle, title, title === 'Datasets' ? '' : 'Datasets'].filter(Boolean).join(' · ')
  }, [title, subtitle])
  const items = catalog?.datasets.filter((d) =>
    [d.name, d.description, d.source, ownerName(d, catalog), d.provider]
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  const link = (href: string) => ({
    href,
    onClick: (event: React.MouseEvent<HTMLAnchorElement>) => inPlace(event, () => navigate(href)),
  })
  return (
    <main className="sky-main">
      <div className="sky-scroll sky-ds">
        <div className="sky-ds-inner">
          {route.kind !== 'directory' && (
            <a className="sky-ds-back" {...link(datasetHref())}>
              ← All datasets
            </a>
          )}
          <header className="sky-ds-line">
            <h1>{title}</h1>
            {route.kind === 'directory' && (
              <>
                <Button variant="subtle" disabled={busy} onClick={reload}>
                  Refresh
                </Button>
                <Button component="a" variant="primary" {...link(datasetHref('new'))}>
                  New dataset
                </Button>
              </>
            )}
          </header>
          {error && (
            <p role="alert">
              {error}{' '}
              <Button variant="subtle" onClick={reload}>
                Retry
              </Button>
            </p>
          )}
          {catalog?.warnings.map((w) => (
            <p key={w} role="alert">
              {w}
            </p>
          ))}
          {route.kind === 'new' ? (
            <NewDataset navigate={navigate} />
          ) : route.kind === 'directory' ? (
            <>
              <p>Browse your full history and choose what each agent can read or change.</p>
              {!!catalog?.datasets.length && (
                <TextInput
                  className="sky-ds-search"
                  aria-label="Search datasets"
                  placeholder="Search by name, source or owner"
                  value={search}
                  onChange={(e) => setSearch(e.currentTarget.value)}
                />
              )}
              {items && catalog && (
                <div className="sky-ds-list">
                  {items.map((d) => (
                    <a className="sky-ds-item" key={d.id} {...link(datasetHref(d.id))}>
                      <div>
                        <strong>{d.name}</strong>
                        <span>{d.description || d.source}</span>
                      </div>
                      <div>
                        <span>
                          {providerName[d.provider]}
                          {d.storage === 'state' ? ' · State' : ''}
                        </span>
                        <span>{ownerName(d, catalog)}</span>
                      </div>
                    </a>
                  ))}
                </div>
              )}
              {!busy &&
                !error &&
                items?.length === 0 &&
                (search ? (
                  <p>No datasets match this search.</p>
                ) : (
                  <section className="sky-ds-empty">
                    <h2>Start with your first dataset</h2>
                    <p>
                      Create a table, connect a CSV from your notebook or import a copy. Your Tracking metrics appear
                      here automatically.
                    </p>
                    <a {...link(datasetHref('new'))}>Create or connect a dataset →</a>
                  </section>
                ))}
              {!catalog && busy && <p>Loading datasets…</p>}
            </>
          ) : route.kind === 'detail' && dataset && catalog ? (
            <>
              <p>
                {providerName[dataset.provider]} ·{' '}
                {dataset.provider === 'sqlite'
                  ? dataset.storage === 'state'
                    ? 'Durable state'
                    : 'User data'
                  : 'Notebook'}{' '}
                · {dataset.owner ? 'Owned by ' + ownerName(dataset, catalog) : 'Owned by you'}
              </p>
              {dataset.description && <p>{dataset.description}</p>}
              <details className="sky-ds-source">
                <summary>Source details</summary>
                <p>{dataset.source}</p>
                <p>Dataset ID · {dataset.id}</p>
              </details>
              <nav className="sky-ds-line sky-ds-tabs" aria-label="Dataset">
                {(Object.keys(tabs) as (keyof typeof tabs)[]).map((tab) => (
                  <a
                    key={tab}
                    {...link(datasetHref(dataset.id, tab))}
                    aria-current={tab === route.tab ? 'page' : undefined}
                  >
                    {tabs[tab]}
                  </a>
                ))}
              </nav>
              {route.tab === 'access' ? (
                <DatasetAccess key={id} dataset={dataset} control={{ catalog, busy, edit }} navigate={navigate} />
              ) : (
                <DatasetRecords key={id} dataset={dataset} history={route.tab === 'history'} reload={reload} />
              )}
            </>
          ) : (
            <p>{busy ? 'Loading dataset…' : 'This dataset is unavailable. Open All datasets to choose another.'}</p>
          )}
        </div>
      </div>
    </main>
  )
}
