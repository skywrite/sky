import { Button } from '@mantine/core'
import { useState } from 'react'
import { checkStatus, estimateLabel, followUp } from '#lib/decisionWizard/guidance.ts'
import { BANDS } from '#lib/decisionWizard/plan.ts'
import { finalCall } from '#lib/decisionWizard/screens.ts'
import type { FutureDecisionSection, FutureDecisionView } from '../../../service/handler/future/types.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { futureRequest } from './request.ts'
import './OutcomeReview.css'

function duration(minutes: number) {
  if (!minutes) return 'Under a minute'
  const parts = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60]
  return parts
    .map((n, i) => (n ? `${n}${['d', 'h', 'm'][i]}` : ''))
    .filter(Boolean)
    .join(' ')
}

export function OutcomeReview({
  decision,
  today,
  weighing,
  outcome,
  refresh,
}: FutureDecisionView & { outcome?: FutureDecisionSection; refresh: () => Promise<void> }) {
  const [editing, edit] = useState(false)
  const [date, setDate] = useState(today)
  const [actual, setActual] = useState('')
  const [learned, setLearned] = useState('')
  const [lesson, setLesson] = useState('')
  const [error, report] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(decision.revision)
  const [saved, setSaved] = useState(false)
  const call = weighing && !weighing.recordedSeparately ? finalCall(weighing.plan, weighing.answers) : undefined
  const answers = weighing?.answers
  const instinct = answers?.instinct != null ? weighing?.plan.options[answers.instinct] : undefined
  const before = answers?.beforeAssessment == null ? undefined : weighing?.plan.options[answers.beforeAssessment]
  const expect = call === undefined ? undefined : answers?.expect?.[call]
  const submit = async () => {
    if (busy) return
    setBusy(true)
    report('')
    try {
      await futureRequest(`/decision/${encodeURIComponent(decision.name)}/outcome`, {
        revision,
        date,
        actual,
        learned,
        lesson,
      })
      edit(false)
      setActual('')
      setLearned('')
      setLesson('')
      setSaved(true)
      await refresh()
    } catch (problem) {
      report((problem as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="sky-outcome">
      {instinct && (
        <p>
          <b>First instinct</b> · {instinct.title}
          {call === undefined
            ? ''
            : call === answers?.instinct
              ? ' · Matched your decision'
              : ' · You changed your mind'}
        </p>
      )}
      {before && (
        <p>
          <b>Before Sky’s assessment</b> · {before.title}
        </p>
      )}
      {decision.minutesToAction !== undefined && (
        <p>
          <b>{duration(decision.minutesToAction)}</b> from decision to first action.
        </p>
      )}
      {decision.firstStep && !decision.actioned && <p>Check off your first step in Today to record when you acted.</p>}
      {expect && (
        <p>
          <b>You expected</b> · {expect}
          {answers?.sure !== undefined && ` · ${BANDS[answers.sure]}`}
        </p>
      )}
      {outcome && (
        <>
          <h3>Outcome</h3>
          <RenderedHtml className="sky-future-document" html={outcome.html} />
        </>
      )}
      {saved && <p role="status">Review added to this decision.</p>}
      {!editing ? (
        <Button
          onClick={() => {
            setRevision(decision.revision)
            setSaved(false)
            edit(true)
          }}
        >
          {outcome ? 'Add a follow-up' : 'Review outcome'}
        </Button>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <label>
            Review date
            <input
              required
              type="date"
              value={date}
              min={decision.since ?? undefined}
              max={today}
              onChange={(e) => setDate(e.currentTarget.value)}
            />
          </label>
          <label>
            What actually happened?
            <textarea
              required
              maxLength={4000}
              rows={3}
              value={actual}
              onChange={(e) => setActual(e.currentTarget.value)}
            />
          </label>
          {weighing?.plan.guide?.questions.map((q, n) => {
            const check = answers?.checks?.[n]
            const estimate = check?.estimates[0]
            return (
              <div key={q.belief}>
                <b>{q.belief}</b>
                <p>
                  {estimate && `Your initial estimate was ${estimateLabel(estimate.probability)}. `}
                  {checkStatus(check)} when you decided. {check?.evidence} {followUp(q, check)}
                </p>
              </div>
            )
          })}
          <label>
            Which assumptions held up? What did you learn later?
            <textarea rows={2} maxLength={4000} value={learned} onChange={(e) => setLearned(e.currentTarget.value)} />
          </label>
          <label>
            What would you do differently next time?
            <textarea rows={2} maxLength={4000} value={lesson} onChange={(e) => setLesson(e.currentTarget.value)} />
          </label>
          {error && (
            <div role="alert">
              {error} <Button onClick={() => void refresh()}>Refresh decision</Button>
            </div>
          )}
          {revision !== decision.revision ? (
            <Button
              onClick={() => {
                setRevision(decision.revision)
                report('')
              }}
            >
              Use the updated decision
            </Button>
          ) : (
            <Button type="submit" loading={busy} variant="primary" disabled={!actual.trim()}>
              Save review
            </Button>
          )}
          <Button disabled={busy} onClick={() => edit(false)}>
            Cancel
          </Button>
        </form>
      )}
    </div>
  )
}
