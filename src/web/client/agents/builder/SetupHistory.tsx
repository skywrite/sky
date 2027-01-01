import { Button, Modal } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { SessionSummary } from '#lib/agents/builderSession.ts'
import { inPlace } from '../../shell/inPlace.ts'
import { request } from '../request.ts'
import { clearDraft, savedBrowserDraft, sessionUrl } from './draft.ts'
import './SetupHistory.css'

type Setup = SessionSummary | NonNullable<ReturnType<typeof savedBrowserDraft>>
type List = { sessions: SessionSummary[]; unreadable: number }

export function SetupHistory({ navigate }: { navigate: (path: string) => void }) {
  const [legacy, setLegacy] = useState(savedBrowserDraft)
  const [history, setHistory] = useState<List>()
  const [error, fail] = useState('')
  const [all, expand] = useState(false)
  const [retry, refresh] = useState(0)
  const [selected, select] = useState<Setup>()
  const [busy, setBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  useEffect(() => {
    const onFocus = () => refresh((value) => value + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    fail('')
    setLegacy(savedBrowserDraft())
    void request<List>('/builder/sessions', { signal: controller.signal })
      .then((list) => {
        if (!controller.signal.aborted) setHistory(list)
      })
      .catch(() => {
        if (!controller.signal.aborted) fail('Couldn’t load unfinished setups.')
      })
    return () => controller.abort()
  }, [retry])

  async function remove(setup: Setup) {
    setBusy(true)
    setDeleteError('')
    try {
      if ('id' in setup) {
        await request('/builder/sessions/' + encodeURIComponent(setup.id), {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision: setup.revision }),
        })
        clearDraft(setup)
        setHistory((list) => list && { ...list, sessions: list.sessions.filter((s) => s.id !== setup.id) })
      } else {
        setup.remove()
        setLegacy(undefined)
      }
      select(undefined)
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : 'Couldn’t delete this setup. Try again.')
    } finally {
      setBusy(false)
      refresh((value) => value + 1)
    }
  }

  // The web bundle can update while the previous service is waiting to restart.
  const drafts = history?.sessions.filter((setup) => !setup.created) ?? []
  const setups = legacy ? [legacy, ...drafts] : drafts
  if (!setups.length && !history?.unreadable && !error && !selected) return null
  return (
    <section className="sky-setup-history" aria-label="Unfinished Setups">
      <h2>Unfinished Setups</h2>
      {error && (
        <p role="alert">
          {error}{' '}
          <button className="builder-link" onClick={() => refresh(retry + 1)}>
            Retry
          </button>
        </p>
      )}
      {!!history?.unreadable && (
        <p role="alert">
          Sky couldn’t read {history.unreadable} saved setups. Check the setup files in your Sky data folder.
        </p>
      )}
      {setups.slice(0, all ? undefined : 3).map((setup) => {
        const href = 'id' in setup ? sessionUrl(setup.id, setup.step) : setup.href
        return (
          <div className="sky-setup-row" key={href}>
            <a href={href} onClick={(event) => inPlace(event, () => navigate(href))}>
              <span>
                <strong>{setup.title}</strong>
                {'updated' in setup && <small>{setup.updated.slice(0, 16).replace('T', ' ')} UTC</small>}
              </span>
              <span>Resume ›</span>
            </a>
            <Button
              variant="danger-quiet"
              size="sm"
              aria-label={'Delete setup “' + setup.title + '”'}
              onClick={() => {
                setDeleteError('')
                select(setup)
              }}
            >
              Delete
            </Button>
          </div>
        )
      })}
      {setups.length > 3 && (
        <button className="builder-link" onClick={() => expand(!all)}>
          {all ? 'Show less' : 'Show all (' + setups.length + ')'}
        </button>
      )}
      {selected && (
        <Modal
          opened
          centered
          title="Delete this setup?"
          onClose={() => !busy && select(undefined)}
          withCloseButton={!busy}
        >
          <p className="sky-setup-name">{selected.title}</p>
          <p>
            {'id' in selected
              ? 'Sky will move all saved versions and any uploaded photos to Trash.'
              : 'This will permanently remove the draft from this browser.'}
          </p>
          {deleteError && (
            <p role="alert" className="sky-agent-delete-error">
              {deleteError}
            </p>
          )}
          <div className="sky-dialog-actions">
            <Button data-autofocus disabled={busy} onClick={() => select(undefined)}>
              Cancel
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void remove(selected)}>
              {'id' in selected ? 'Move to Trash' : 'Delete draft'}
            </Button>
          </div>
        </Modal>
      )}
    </section>
  )
}
