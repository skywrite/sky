import type { AssignmentSummary } from '#lib/agents/assignments.ts'
import { selfKey } from '#lib/agents/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { agentSettingsHref } from './routes.ts'
import './AssignmentLimit.css'

type LimitItem = Pick<AssignmentSummary, 'id' | 'scheduleNote' | 'dailyLimit' | 'feedbackStatus'>
const scopes = { item: 'This result', assignment: 'Whole assignment', preference: 'Future work', unclassified: '' }

export function AssignmentLimit({
  agent,
  navigate,
  item,
  title,
}: {
  agent: string
  navigate: (path: string) => void
  item: LimitItem
  title?: string
}) {
  const settings = agentSettingsHref(agent, 'machine')
  const { dailyLimit: limit, scheduleNote, feedbackStatus: feedback } = item
  const pendingFeedback = feedback && feedback.status !== 'received'
  const direction = feedback?.direction
  if (!limit && !scheduleNote && !pendingFeedback) return null
  return (
    <div className="sky-assignment-limit" data-paused={limit || scheduleNote ? true : undefined} role="status">
      <div>
        {title && <div className="sky-assignment-limit-title">{title}</div>}
        {(limit || scheduleNote) && <strong>Daily limit reached</strong>}
        {limit ? (
          <div>
            {limit.used} of {limit.limit} attempts used · Resets {limit.resetOn}
          </div>
        ) : (
          scheduleNote && <div>{scheduleNote}</div>
        )}
        {limit?.source === 'agent' && agent !== selfKey && (
          <a
            href={settings}
            onClick={(event) => {
              event.stopPropagation()
              inPlace(event, () => navigate(settings))
            }}
          >
            Manage work limits
          </a>
        )}
        {pendingFeedback && (
          <div className="sky-feedback-status">
            <strong>
              {feedback.status === 'saved' ? 'Feedback saved' : 'Working with your feedback'}
              {direction && scopes[direction.scope] && ' · ' + scopes[direction.scope]}
            </strong>
            {direction && <div>Next · {direction.next}</div>}
          </div>
        )}
      </div>
    </div>
  )
}
