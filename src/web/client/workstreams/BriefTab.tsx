import { Button, Textarea } from '@mantine/core'
import { useState } from 'react'
import type { Activity } from '#lib/workstreams/types.ts'
import { ActivityRow } from './ActivityRow.tsx'
import { statusGroup } from './projectStatus.ts'
import { ProposalRow } from './ProposalRow.tsx'
import { Prose } from './Prose.tsx'
import { RelatedWork } from './RelatedWork.tsx'
import { relationshipsFor, requiredResultAvailable } from './relationshipModel.ts'
import { workstreamSkyMessage } from './skyMessage.ts'
import { complete, moment, useWorkstreamDetail } from './WorkstreamDetailContext.ts'

export function BriefTab({
  decisions,
  request,
  savedRequest,
  onRequestChange,
  onReview,
}: {
  decisions: Activity[]
  request: string
  savedRequest: string
  onRequestChange: (text: string) => void
  onReview: (noteOnly?: boolean) => void
}) {
  const { item, all, runs, communications, busy, onRelate, openEditor, openArtifact, showView } = useWorkstreamDetail()
  const active = statusGroup(item.state) === 'active'
  const currentRun = runs.find((run) => run.status === 'running')
  const needsReview = item.activities.find(
    (activity) =>
      !complete(activity) &&
      !!activity.outboxId &&
      communications.some(
        (value) => value.id === activity.outboxId && (value.status === 'needs_review' || value.stale),
      ),
  )
  const attention = decisions[0] ?? needsReview
  const nextActions = item.activities.filter(
    (activity) =>
      activity.id !== attention?.id &&
      activity.kind !== 'decision' &&
      !activity.subworkstreamId &&
      !complete(activity) &&
      activity.state !== 'waiting' &&
      activity.requires.every((requirement) => requiredResultAvailable(requirement, all)),
  )
  const waiting = item.activities.find(
    (activity) =>
      !complete(activity) &&
      !activity.subworkstreamId &&
      activity.kind !== 'decision' &&
      activity.id !== attention?.id &&
      !nextActions.includes(activity),
  )
  const planned = item.activities.filter((a) => !['canceled', 'proposed'].includes(a.state) && !a.subworkstreamId)
  const finished = planned.filter((a) => a.state === 'done').length
  const goals = item.goals ?? []
  const achieved = goals.filter((g) => g.done).length
  const latest = item.history.findLast((event) => event.kind !== 'created' && event.summary !== 'Updated the project.')
  const relatedWork = relationshipsFor(item, all)
  const relationProposal = item.proposals?.find((proposal) => proposal.kind === 'relation')
  const latestArtifact = item.artifacts.at(-1)
  const skyMessage = workstreamSkyMessage(item.sky, runs)
  const skyActivity = item.activities.find(
    (activity) =>
      !complete(activity) &&
      activity.executor === 'sky' &&
      (activity.state === 'running' || activity.state === 'waiting'),
  )
  return (
    <div className="sky-workstream-brief-columns">
      <div className="sky-workstream-brief-main">
        <section className="sky-workstream-section sky-workstream-brief-status">
          <div className="sky-workstream-section-head">
            <h3>Where things stand</h3>
            <Button size="xs" onClick={() => showView('history')}>
              View history
            </Button>
          </div>
          {!!goals.length && (
            <>
              <div className="sky-project-progress">
                <progress aria-label="Goals achieved" value={achieved} max={goals.length} />
                <span>
                  {achieved} of {goals.length} {goals.length === 1 ? 'goal' : 'goals'} achieved
                </span>
              </div>
              <details className="sky-workstream-disclosure">
                <summary>Goals and evidence</summary>
                {goals.map((goal) => (
                  <div key={goal.id}>
                    <strong>
                      {goal.done ? '✓ ' : '○ '}
                      {goal.title}
                    </strong>
                    {goal.evidence && <BriefProse text={goal.evidence} />}
                  </div>
                ))}
                <Button size="sm" onClick={() => openEditor('overview')}>
                  Update goals
                </Button>
              </details>
            </>
          )}
          {!goals.length && !!planned.length && (
            <div className="sky-project-progress">
              <progress aria-label="Recorded work completed" value={finished} max={planned.length} />
              <span>
                {finished} of {planned.length} {planned.length === 1 ? 'step' : 'steps'} done
              </span>
            </div>
          )}
          {item.metrics.map((m) => (
            <p key={m.id}>
              {m.name} · {m.current || 'No reading yet'}
              {m.target && ' / ' + m.target} {m.unit}
            </p>
          ))}
          {item.state === 'active' && planned.length > 0 && finished === planned.length && (
            <p className="sky-workstream-hint">
              All recorded steps are done. Check whether the outcome has been achieved.
            </p>
          )}
          {item.understanding ? (
            <BriefProse text={item.understanding} />
          ) : !active || latest || planned.length ? null : (
            <p className="sky-workstream-hint">
              No update recorded yet. Tell Sky what you know to start shaping the work.
            </p>
          )}
        </section>
        {latest && latest.summary && latest.summary !== item.understanding && (
          <section className="sky-workstream-section">
            <div className="sky-workstream-section-head">
              <h3>What changed</h3>
              <span className="sky-workstream-date">{moment(latest.at)}</span>
            </div>
            <BriefProse text={latest.summary} />
          </section>
        )}
        {active && attention && (
          <section className="sky-workstream-section sky-workstream-brief-next sky-project-decision">
            <h3>{attention.kind === 'decision' ? 'Your next decision' : 'Needs your review'}</h3>
            <ActivityRow key={attention.id} activity={attention} />
          </section>
        )}
        {!active ? null : nextActions.length || waiting ? (
          <section className="sky-workstream-section sky-workstream-brief-next">
            <div className="sky-workstream-section-head">
              <h3>Next steps</h3>
              <Button size="xs" onClick={() => showView('work')}>
                View all work
              </Button>
            </div>
            {nextActions.slice(0, 3).map((action) => (
              <ActivityRow key={action.id} activity={action} />
            ))}
            {waiting && <ActivityRow key={waiting.id} activity={waiting} />}
          </section>
        ) : (
          <section className="sky-workstream-section">
            <div className="sky-workstream-section-head">
              <h3>Next move</h3>
              <Button size="xs" onClick={() => showView('work')}>
                View all work
              </Button>
            </div>
            <p className="sky-workstream-hint">
              {item.activities.some((activity) => !complete(activity))
                ? 'Work is waiting. Open the activities to see the inputs or decisions needed.'
                : item.activities.length
                  ? 'The recorded activities are finished. Review whether the outcome has been achieved.'
                  : 'Add one useful action, or ask Sky to help find the next move.'}
            </p>
          </section>
        )}
      </div>
      <div className="sky-workstream-brief-side">
        {active ? (
          <section className="sky-workstream-sky sky-workstream-brief-sky">
            <div className="sky-workstream-section-head">
              <h3>
                <span className="sky-workstream-sky-mark">✦</span>
                {currentRun ? 'Sky is working' : 'Sky'}
              </h3>
              <Button size="xs" onClick={() => openEditor('sky')}>
                {item.sky.mode === 'off' ? 'Give responsibility' : 'Responsibility'}
              </Button>
            </div>
            {currentRun ? (
              <p>Review started {moment(currentRun.started)}. Results will appear here when it finishes.</p>
            ) : skyMessage.summary ? (
              <BriefProse text={skyMessage.summary} />
            ) : skyMessage.error ? null : skyActivity ? (
              <p>
                {skyActivity.state === 'waiting' ? `Waiting for ${skyActivity.waitingFor || 'an input'}` : 'Working on'}
                : {skyActivity.title}
              </p>
            ) : (
              <p>
                {item.sky.mode === 'off'
                  ? 'Ask Sky to help with a next move. Ongoing help is off.'
                  : 'Ongoing help is enabled. No review result has been recorded yet.'}
              </p>
            )}
            {skyMessage.error && <p className="sky-workstreams-error">{skyMessage.error}</p>}
            {latestArtifact && (
              <button
                className="sky-workstream-artifact"
                type="button"
                disabled={busy}
                onClick={() => openArtifact(latestArtifact)}
              >
                <span aria-hidden="true">▤</span>
                <span>
                  <strong>{latestArtifact.title}</strong>
                  <small>Prepared work · {moment(latestArtifact.created)}</small>
                </span>
                <span aria-hidden="true">↗</span>
              </button>
            )}
            <Textarea
              aria-label="What changed, or what would you like to move forward?"
              placeholder="What changed, or what would you like to move forward?"
              autosize
              minRows={2}
              maxRows={6}
              maxLength={20000}
              value={request}
              disabled={busy}
              onChange={(event) => onRequestChange(event.currentTarget.value)}
            />
            {savedRequest && request.trim() === savedRequest && (
              <p className="sky-workstream-hint" role="status">
                Your note is saved. You can retry asking Sky without saving it again.
              </p>
            )}
            <div className="sky-workstream-brief-actions">
              <Button variant="primary" size="sm" disabled={busy || !!currentRun} onClick={() => onReview()}>
                {request.trim() ? 'Send to Sky' : 'Review this project'}
              </Button>
              <Button size="sm" disabled={busy || !request.trim()} onClick={() => onReview(true)}>
                Save note only
              </Button>
            </div>
          </section>
        ) : (
          <section className="sky-workstream-section">
            <h3>{item.state === 'paused' ? 'Paused' : item.state === 'completed' ? 'Completed' : 'Canceled'}</h3>
            <p className="sky-workstream-hint">
              Sky has stopped ongoing work. You can still review the project’s documents, decisions and history.
            </p>
          </section>
        )}
        <section className="sky-workstream-section sky-workstream-brief-relations">
          <div className="sky-workstream-section-head">
            <h3>The wider picture</h3>
            <Button size="xs" onClick={() => onRelate(item.id)}>
              Relate to…
            </Button>
          </div>
          {relatedWork.length ? (
            <RelatedWork limit={3} />
          ) : (
            <p className="sky-workstream-hint">Connect this outcome to work it supports or needs a result from.</p>
          )}
          {relatedWork.length > 3 && (
            <Button size="xs" onClick={() => showView('details')}>
              View all {relatedWork.length} relationships
            </Button>
          )}
          {relationProposal && <ProposalRow proposal={relationProposal} />}
        </section>
      </div>
    </div>
  )
}

function BriefProse({ text }: { text: string }) {
  const { roomy } = useWorkstreamDetail()
  const [expanded, setExpanded] = useState(false)
  const long = !roomy && (text.length > 280 || text.split('\n').length > 3)
  return (
    <div className="sky-workstream-brief-prose">
      <div className={long && !expanded ? 'sky-workstream-brief-clamped' : undefined}>
        <Prose text={text} />
      </div>
      {long && (
        <Button size="xs" variant="primary-quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Read full update'}
        </Button>
      )}
    </div>
  )
}
