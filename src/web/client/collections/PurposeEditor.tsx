import { Button, Textarea } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import type { Filter, Discovery } from '../../../service/handler/collections/types.ts'
import { request, errorText } from './api.ts'

export function PurposeEditor({
  filter,
  change,
  disabled,
  prepare,
}: {
  filter: Filter
  change: (next: Filter) => void
  disabled?: boolean
  prepare?: (busy: boolean) => void
}) {
  const [open, expand] = useState(false)
  const [message, set] = useState('')
  const [remaining, more] = useState(false)
  const [busy, wait] = useState(false)
  const [issue, fail] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const latest = useRef(filter)
  latest.current = filter
  const discover = async () => {
    const job = new AbortController()
    pending.current = job
    prepare?.(true)
    wait(true)
    fail('')
    set('')
    try {
      const result = await request<Discovery>('discover', filter, job.signal)
      if (job.signal.aborted) return
      if (JSON.stringify(latest.current) !== JSON.stringify(filter)) {
        set('Your selection changed. Check again to include those changes.')
        return
      }
      more(result.examined < result.candidates)
      change({ ...filter, findings: result.findings })
      set(
        result.candidates
          ? 'Checked ' +
              result.examined +
              ' of ' +
              result.candidates +
              ' possible matches. ' +
              result.findings.length +
              ' included by Sky.'
          : 'No further matches found.',
      )
    } catch (e) {
      if (!job.signal.aborted) fail(errorText(e))
    } finally {
      if (!job.signal.aborted) {
        wait(false)
        prepare?.(false)
      }
    }
  }
  if (!open)
    return (
      <div className="skc-purpose">
        {filter.purpose && (
          <>
            <p>{filter.purpose}</p>
            <small>Sky checks relevant excerpts with your AI model while the collection is private.</small>
          </>
        )}
        <div>
          <button type="button" disabled={disabled} className="builder-link" onClick={() => expand(true)}>
            {filter.purpose ? 'Edit purpose' : 'Find documents by purpose'}
          </button>
        </div>
      </div>
    )
  return (
    <div className="skc-purpose">
      <Textarea
        autosize
        minRows={2}
        maxRows={8}
        maxLength={1200}
        disabled={disabled || busy}
        label="What should Sky look for?"
        placeholder="Describe what belongs here and what to leave out."
        value={filter.purpose ?? ''}
        onChange={(e) => {
          set('')
          fail('')
          more(false)
          change({ ...filter, purpose: e.currentTarget.value, findings: undefined })
        }}
      />
      <small>
        Sky checks relevant excerpts with your AI model. Private collections update automatically. Shared collections
        require review.
      </small>
      <div className="skc-actions">
        <Button
          size="sm"
          variant="secondary"
          loading={busy}
          disabled={disabled || !filter.purpose?.trim()}
          onClick={() => void discover()}
        >
          {remaining ? 'Check more documents' : 'Check for matches'}
        </Button>
        <Button size="sm" disabled={disabled || busy} onClick={() => expand(false)}>
          Done
        </Button>
        <Button
          size="sm"
          disabled={disabled || busy}
          onClick={() => {
            change({ ...filter, purpose: undefined, findings: undefined })
            expand(false)
            more(false)
            set('')
            fail('')
          }}
        >
          Remove purpose
        </Button>
      </div>
      {message && <small role="status">{message}</small>}
      {issue && <p role="alert">{issue}</p>}
    </div>
  )
}
