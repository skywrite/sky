import type { AgentSummary } from '#lib/agents/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { agentHref } from './routes.ts'
import './HarnessNotice.css'

const clock = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

type Props = {
  agent: AgentSummary
  latest?: AgentSummary['fallback']
  navigate?: (to: string) => void
}

export function HarnessNotice({ agent, latest, navigate }: Props) {
  const notice = latest && (!agent.fallback || latest.at > agent.fallback.at) ? latest : agent.fallback
  if (!notice) return null
  const activity = agentHref(agent.key, 'activity')
  return (
    <aside className="sky-agent-info sky-harness-notice" role="status">
      <strong>{agent.name} switched from Codex to Pi</strong>
      <span>{clock.format(notice.at)}</span>
      <p>
        {notice.detail}{' '}
        {navigate && (
          <a href={activity} onClick={(event) => inPlace(event, () => navigate(activity))}>
            View Activity
          </a>
        )}
      </p>
    </aside>
  )
}
