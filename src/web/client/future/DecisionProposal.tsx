import { Button } from '@mantine/core'
import { useState } from 'react'
import type { DecisionSuggestion, RecordDecisionResult } from '../../../service/handler/future/types.ts'
import { niceDate } from './dates.ts'
import { EvidenceLinks } from './EvidenceLinks.tsx'
import { futureRequest } from './request.ts'

export function DecisionProposal({
  suggestion,
  today,
  edit,
  saved,
  refresh,
  checking,
}: {
  suggestion: DecisionSuggestion
  today: string
  edit: () => void
  saved: (result: RecordDecisionResult) => Promise<void>
  refresh: () => Promise<void>
  checking: boolean
}) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const choose = async (action: 'confirm' | 'dismiss') => {
    setBusy(action)
    setError('')
    try {
      const url = `/decision/${encodeURIComponent(suggestion.name)}/${action}`
      if (action === 'confirm') await saved(await futureRequest<RecordDecisionResult>(url, { id: suggestion.id }))
      else {
        await futureRequest(url, { id: suggestion.id })
        await refresh()
      }
    } catch (problem) {
      setError((problem as Error).message)
    } finally {
      setBusy('')
    }
  }
  return (
    <div className="sky-record-proposal">
      <div className="sky-record-label">Looks like you decided on {niceDate(suggestion.when, today)}</div>
      <p>{suggestion.decision}</p>
      {suggestion.why && <p className="sky-record-why">{suggestion.why}</p>}
      <EvidenceLinks sources={suggestion.sources} today={today} />
      <div className="sky-record-actions">
        <Button
          size="sm"
          variant="primary"
          loading={busy === 'confirm'}
          disabled={!!busy || checking}
          onClick={() => void choose('confirm')}
        >
          Confirm decision
        </Button>
        <Button size="sm" disabled={!!busy} onClick={edit}>
          Edit
        </Button>
        <Button
          size="sm"
          loading={busy === 'dismiss'}
          disabled={!!busy || checking}
          onClick={() => void choose('dismiss')}
        >
          Still deciding
        </Button>
      </div>
      {error && (
        <p className="sky-future-form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
