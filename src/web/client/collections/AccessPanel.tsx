import { Button, Modal, Checkbox } from '@mantine/core'
import { useState, useEffect } from 'react'
import { count, type Item, modes, type Access, type Mode } from '../../../service/handler/collections/types.ts'
import { request, errorText, priorChoices } from './api.ts'
import { DocumentRows } from './DocumentRows.tsx'
import { GrantReview } from './GrantReview.tsx'

export function AccessPanel({
  access,
  collection,
  close,
  refresh,
}: {
  access: Access
  collection: string
  close: () => void
  refresh: () => void
}) {
  const [edit, select] = useState(false)
  const [mode, set] = useState(access.mode)
  const [allow, play] = useState(access.recordings)
  const [busy, wait] = useState(false)
  const [issue, fail] = useState('')
  const [remove, ask] = useState(false)
  const [overlap, other] = useState<{ name: string; items: Item[] }[]>([])
  const [items, show] = useState<Item[]>()
  useEffect(() => {
    if (access.paused) return
    const controller = new AbortController()
    void request<typeof overlap>('overlap', { id: access.id }, controller.signal)
      .then(other)
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    void request<Item[]>('shared-documents', { id: access.id }, controller.signal)
      .then(show)
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [access.id, access.paused])
  async function apply(action: string, document?: string, bulk = false) {
    wait(true)
    fail('')
    try {
      await request('access', {
        id: access.id,
        action,
        document,
        documents:
          bulk || document
            ? access.pending.filter((d) => bulk || d.id === document).map(({ id, revision }) => ({ id, revision }))
            : undefined,
        mode,
        recordings: allow,
      })
      refresh()
      close()
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  const recipient = access.agent ? { agent: access.agent } : { email: access.email!, name: access.name }
  if (edit && items)
    return (
      <GrantReview
        who={access.email ?? access.name}
        agent={!!access.agent}
        recipient={recipient}
        label="Update access"
        busy={busy}
        error={issue}
        selection={{
          ids: [access.collection],
          mode,
          recordings: allow,
          ...priorChoices([access]),
        }}
        close={() => select(false)}
        confirm={async (revision, choices) => {
          wait(true)
          try {
            await request('share', { ...choices, revision, recipient })
            refresh()
            close()
          } catch (e) {
            fail(errorText(e))
          } finally {
            wait(false)
          }
        }}
      />
    )
  return (
    <Modal centered opened onClose={close} title={access.name} size={640}>
      <div className="skc-dialog">
        <p>
          <strong>{collection}</strong> · {access.email ?? 'Agent'} · Read only
        </p>
        {overlap.map((g) => (
          <details key={g.name} open={remove}>
            <summary>
              Also shared through {g.name} · {count(g.items.length)}
            </summary>
            <DocumentRows rows={g.items} sharing={{ recordings: true }} />
          </details>
        ))}
        {remove ? (
          <p>
            Remove access to this collection? Documents shared through other collections stay available.
            {access.agent ? ' Sky moves unchanged copies to Trash on the next sync.' : ''} Downloaded copies and
            quotations may remain.
          </p>
        ) : (
          <>
            {access.link && <TextInputLink url={access.link} />}
            {access.paused ? (
              <p role="alert">The collection changed outside Sky. Review it and share again to restore access.</p>
            ) : (
              <>
                <details>
                  <summary>{count(items?.length ?? access.count)} shared</summary>
                  <div className="skc-picks">
                    {items ? <DocumentRows rows={items} sharing={access} /> : <p>Loading documents…</p>}
                  </div>
                </details>
                <button className="skc-link" disabled={!items || busy} onClick={() => select(true)}>
                  Edit documents and files
                </button>
                {access.pending.length > 0 && <strong>Review additions</strong>}
                {access.pending.length > 1 && (
                  <div className="skc-actions">
                    <Button disabled={busy} onClick={() => apply('allow', undefined, true)}>
                      Approve all {access.pending.length}
                    </Button>
                    <Button disabled={busy} onClick={() => apply('skip', undefined, true)}>
                      Keep all private
                    </Button>
                  </div>
                )}
                {access.pending.map((d) => (
                  <div key={d.id}>
                    <DocumentRows rows={[d]} sharing={access} />
                    <div className="skc-actions">
                      <Button disabled={busy} onClick={() => apply('skip', d.id)}>
                        Keep private
                      </Button>
                      <Button disabled={busy} onClick={() => apply('allow', d.id)}>
                        Share document
                      </Button>
                    </div>
                  </div>
                ))}
                <div className="skc-settings">
                  <label>
                    Future additions{' '}
                    <select aria-label="Future additions" value={mode} onChange={(e) => set(e.target.value as Mode)}>
                      {Object.entries(modes).map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Checkbox
                    label="Allow playback of recordings"
                    checked={allow}
                    onChange={(e) => play(e.target.checked)}
                  />
                  {mode === 'live' && access.mode !== 'live' && (
                    <p>New matches will be shared automatically. Review the current selection first.</p>
                  )}
                </div>
              </>
            )}
          </>
        )}
        {issue && <p role="alert">{issue}</p>}
        <div className="sky-dialog-actions">
          {remove ? (
            <>
              <Button onClick={() => ask(false)}>Cancel</Button>
              <Button color="red" loading={busy} onClick={() => apply('revoke')}>
                Confirm removal
              </Button>
            </>
          ) : (
            <>
              <Button color="red" variant="subtle" onClick={() => ask(true)}>
                Remove access
              </Button>
              <Button loading={busy} disabled={access.paused || !items} variant="primary" onClick={() => select(true)}>
                Review changes
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}
function TextInputLink({ url }: { url: string }) {
  return (
    <label>
      Invitation link
      <input className="skc-copy" value={url} readOnly onFocus={(e) => e.currentTarget.select()} />
    </label>
  )
}
