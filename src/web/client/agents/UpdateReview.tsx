import { Button, Textarea } from '@mantine/core'
import { useState } from 'react'
import type { UpdateReview as Report } from '#lib/agents/maintenance/review.ts'
import { request } from './request.ts'

/** Load private diagnostic text only when the owner opens this incident. */
export function UpdateReview({ agent, id, decision }: { agent: string; id: string; decision: boolean }) {
  const [report, setReport] = useState<Report>()
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function load(reply?: Report) {
    setBusy(true)
    setError('')
    try {
      const result = await request<Report>(
        '/' + encodeURIComponent(agent) + '/maintenance/' + encodeURIComponent(id),
        reply
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ target: reply.target, revision: reply.revision, answer }),
            }
          : undefined,
      )
      setReport(result)
      if (result.answered) setAnswer('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not confirm the update status. Reload the report.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open && !report && !busy) void load()
      }}
    >
      <summary>Review update</summary>
      {error && <p role="alert">{error}</p>}
      {report && (
        <>
          <p>{report.summary}</p>
          {report.evidence && <div className="sky-assignment-text">{report.evidence}</div>}
          {report.answered ? (
            <p role="status">Answer saved for the next eligible Heartbeat.</p>
          ) : report.revision && decision ? (
            <>
              <Textarea
                label="Your decision"
                autosize
                minRows={2}
                maxRows={9}
                maxLength={1200}
                value={answer}
                onChange={(event) => setAnswer(event.currentTarget.value)}
                disabled={busy}
                description="The agent will recheck the update under its existing permissions."
              />
              <Button variant="primary" disabled={busy || !!error || !answer.trim()} onClick={() => void load(report)}>
                Send answer
              </Button>
            </>
          ) : (
            decision && (
              <p>
                There is no open question under the current maintenance permission. Check the agent’s update settings.
              </p>
            )
          )}
        </>
      )}
      <Button variant="subtle" loading={busy} onClick={() => void load()}>
        Reload report
      </Button>
    </details>
  )
}
