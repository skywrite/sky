import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import { type ExplorerEntry, fileHref } from '../explorer/explorer.tsx'

async function folders(path: string, signal: AbortSignal): Promise<ExplorerEntry[] | null> {
  const response = await fetch(`/explorer/_api/dir?path=${encodeURIComponent(path)}`, { signal })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`Could not open the ${path} folder (HTTP ${response.status}).`)
  const listing: { entries: ExplorerEntry[] } = await response.json()
  return listing.entries.filter((entry) => entry.kind === 'dir')
}

export function ProjectsPage() {
  const [view, setView] = useState<{ open: ExplorerEntry[]; hasProjectDirectory: boolean } | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    async function load() {
      setError('')
      const roots = await folders('projects', abort.signal)
      const active = roots?.find((entry) => entry.name === 'open')
      const open = active ? await folders(active.path, abort.signal) : []
      if (!abort.signal.aborted) setView({ open: open ?? [], hasProjectDirectory: roots !== null })
    }
    void load().catch((cause: unknown) => {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load your projects.')
    })
    return () => abort.abort()
  }, [attempt])
  return (
    <main className="sky-main">
      <div className="sky-scroll">
        <div className="sky-col">
          <header className="sky-set-heading">
            <h1>Projects</h1>
          </header>
          {error ? (
            <div role="alert">
              <p>{error}</p>
              <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
            </div>
          ) : !view ? (
            <p role="status">Loading projects…</p>
          ) : (
            <>
              {view.open.length ? (
                <section aria-label="Open projects">
                  <h2 className="sky-list-heading">Open projects</h2>
                  <div className="sky-list">
                    {view.open.map((entry) => (
                      <a key={entry.path} href={fileHref(entry.path)} className="sky-list-row">
                        {entry.name}
                      </a>
                    ))}
                  </div>
                </section>
              ) : (
                <div>
                  <h2>No open projects</h2>
                  <p>
                    To start a project, run <code>sky projects:new</code> in your terminal.
                  </p>
                </div>
              )}
              {view.hasProjectDirectory && (
                <a className="sky-showlink" href={fileHref('projects')}>
                  Browse all project folders
                </a>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  )
}
