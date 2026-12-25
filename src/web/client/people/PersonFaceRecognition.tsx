import { Button, Modal } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { ProfileDetail } from '../../../service/handler/people/types.ts'

/**
 * Host-local face recognition summary & Forget control inside a Person profile's Details sidebar.
 * Only appears when this computer holds confirmed local examples for this person.
 */
export function PersonFaceRecognition({ profile }: { profile: ProfileDetail }) {
  const [count, setCount] = useState(0)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [modalError, setModalError] = useState('')

  useEffect(() => {
    setConfirmOpen(false)
    setModalError('')
    setStatus('')
    setCount(0)
    if (profile.type !== 'person' || !profile.name) return
    let alive = true
    void fetch('/docs/_api/media/faces/status')
      .then((r) => (r.ok ? (r.json() as Promise<{ summary?: { byPerson?: Record<string, number> } }>) : null))
      .then((data) => {
        if (!alive) return
        const byPerson = data?.summary?.byPerson ?? {}
        const exact = byPerson[profile.name] ?? 0
        if (exact > 0) {
          setCount(exact)
          return
        }
        const lower = profile.name.trim().toLowerCase()
        const matched = Object.entries(byPerson).find(([name]) => name.trim().toLowerCase() === lower)
        setCount(matched ? matched[1] : 0)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [profile.id, profile.name, profile.type])

  if (profile.type !== 'person' || (count === 0 && !status)) return null

  const forget = async () => {
    setBusy(true)
    setModalError('')
    setStatus('')
    try {
      const res = await fetch('/docs/_api/media/faces/forget', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ personName: profile.name, personPath: profile.id }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string }
        setModalError(body.message ?? 'Could not clear local recognition examples.')
      } else {
        setCount(0)
        setConfirmOpen(false)
        setStatus(`Forgot local face examples for ${profile.name}.`)
      }
    } catch {
      setModalError('Could not reach Sky to clear local recognition examples.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="sky-people-recognition">
      <h3>Face Recognition</h3>
      {count > 0 ? (
        <>
          <p className="sky-people-recognition-note">
            {count} local {count === 1 ? 'example' : 'examples'} on this computer.
          </p>
          <Button size="xs" variant="danger-quiet" onClick={() => setConfirmOpen(true)}>
            Forget this person
          </Button>
        </>
      ) : null}
      {status ? (
        <p className="sky-people-recognition-note" role="status">
          {status}
        </p>
      ) : null}
      <Modal
        opened={confirmOpen}
        onClose={() => {
          if (!busy) {
            setConfirmOpen(false)
            setModalError('')
          }
        }}
        title={`Forget ${profile.name} in face recognition?`}
        centered
      >
        <div className="sky-confirm">
          <p style={{ margin: 0, color: 'var(--sky-text-2)' }}>
            This removes {profile.name}’s local face examples on this computer so Sky stops recognizing them in future
            photos. Visible <code>rel:</code> tags, captions, filenames, and original photos stay untouched.
          </p>
          {modalError ? (
            <p role="alert" style={{ margin: 0, color: 'var(--sky-action-danger)', fontSize: 13.5 }}>
              {modalError}
            </p>
          ) : null}
          <div className="sky-dialog-actions">
            <Button variant="secondary" disabled={busy} onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void forget()}>
              Forget this person
            </Button>
          </div>
        </div>
      </Modal>
    </section>
  )
}
