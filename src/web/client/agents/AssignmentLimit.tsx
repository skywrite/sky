import { Button } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import type { AssignmentReport, AssignmentSummary } from '#lib/agents/assignments.ts'
import { request } from './request.ts'
import { agentSettingsHref } from './routes.ts'
import './AssignmentLimit.css'

type LimitItem = Pick<AssignmentSummary, 'id' | 'scheduleNote' | 'dailyLimit' | 'feedbackStatus'>

const scopes = { item: 'This result', assignment: 'Whole assignment', preference: 'Future work', unclassified: '' }

export function AssignmentLimit({
  agent,
  item,
  disabled,
  refresh,
  title,
}: {
  agent: string
  item: LimitItem
  disabled?: boolean
  refresh: () => void
  title?: string
}) {
  const [sending, setSending] = useState(false)
  const pending = useRef(false)
  const [result, setResult] = useState<{ revision: string; error?: string; total?: number }>()
  const { id, dailyLimit: limit, scheduleNote, feedbackStatus: feedback } = item
  useEffect(() => {
    if (!result?.total) return
    const timeout = window.setTimeout(() => setResult(undefined), 10000)
    return () => window.clearTimeout(timeout)
  }, [result])
  const receipt = result && (!limit || result.revision === limit.revision) ? result : undefined
  async function boost() {
    if (pending.current || !limit?.boostBy) return
    pending.current = true
    setSending(true)
    const { revision, boostBy } = limit
    try {
      const report = await request<AssignmentReport>('/' + encodeURIComponent(agent) + '/assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'boost', id, revision }),
      })
      if (report.selected?.id !== id)
        throw new Error('The agent did not confirm the change. Refresh Work to check the limit.')
      setResult({ revision, total: limit.limit + boostBy })
      refresh()
    } catch (error) {
      setResult({
        revision,
        error: error instanceof Error ? error.message : 'Could not confirm the change. Check Work before retrying.',
      })
    } finally {
      pending.current = false
      setSending(false)
    }
  }
  const pendingFeedback = feedback && feedback.status !== 'received'
  const direction = feedback?.direction
  if (!limit && !scheduleNote && !pendingFeedback && !receipt?.total) return null
  const paused = !receipt?.total && (limit || scheduleNote)
  return (
    <div className="sky-assignment-limit" data-paused={paused ? true : undefined} role="status">
      <div>
        {title && <div className="sky-assignment-limit-title">{title}</div>}
        {receipt?.total ? (
          <strong>Today’s limit increased to {receipt.total} runs.</strong>
        ) : limit ? (
          <>
            <strong>{limit.reserved ? 'Automatic work paused' : 'Daily limit reached'}</strong>
            <div>
              {limit.limit === 1 && limit.used === 1 ? '1 run used' : limit.used + ' of ' + limit.limit + ' runs used'}{' '}
              · <span>Resets {limit.resetOn}</span>
              {limit.reserved && <div>One run is reserved for your feedback.</div>}
            </div>
          </>
        ) : scheduleNote ? (
          <>
            <strong>Daily limit reached</strong>
            <div>{scheduleNote}</div>
            <a href={agentSettingsHref(agent, 'software')}>Update the agent to add runs here</a>
          </>
        ) : null}
        {pendingFeedback && (
          <div className="sky-feedback-status">
            <strong>
              {feedback.status === 'saved' ? 'Feedback saved' : 'Working with your feedback'}
              {direction && scopes[direction.scope] && ' · ' + scopes[direction.scope]}
            </strong>
            {direction && <div>Next · {direction.next}</div>}
          </div>
        )}
        {limit && receipt?.error && <div role="alert">{receipt.error}</div>}
      </div>
      {limit && limit.boostBy > 0 && !receipt?.total && (
        <Button variant="primary" disabled={disabled || sending} loading={sending} onClick={() => void boost()}>
          Add {limit.boostBy} {limit.boostBy === 1 ? 'run' : 'runs'} today
        </Button>
      )}
    </div>
  )
}
