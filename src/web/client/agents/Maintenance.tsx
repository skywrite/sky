import type { AgentSummary } from '#lib/agents/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { agentWorkHref } from './routes.ts'
import { UpdateReview } from './UpdateReview.tsx'
import './Maintenance.css'

const labels = {
  checking: 'Checking',
  verified: 'Recovery verified',
  decision: 'Needs your answer',
  blocked: 'Needs attention',
}

export function Maintenance({
  agent,
  ready,
  navigate,
  notebook,
}: {
  agent: AgentSummary
  ready: boolean
  navigate: (path: string) => void
  notebook?: string
}) {
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: agent.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  const items = agent.maintenance ?? []
  const active = items.filter((item) => item.state !== 'verified')
  const history = items.filter((item) => item.state === 'verified')
  const row = (item: (typeof items)[number]) => {
    const href = item.workId && ready ? agentWorkHref(agent.key, item.workId) : undefined
    return (
      <article key={item.id} data-state={item.state}>
        <div>
          <strong>{labels[item.state]}</strong> · {clock.format(item.at)}
        </div>
        <p>{item.message}</p>
        {href && (
          <a href={href} onClick={(event) => inPlace(event, () => navigate(href))}>
            {item.state === 'verified' ? 'View repair report' : 'Open repair in Work'}
          </a>
        )}
        {item.target && ready && <UpdateReview agent={agent.key} id={item.id} decision={item.state === 'decision'} />}
        {notebook && item.open && (
          <a href={notebook + item.open} target="_blank" rel="noopener noreferrer">
            {item.open === 'automations' ? 'Open Automations' : 'Open About Sky'} ↗
          </a>
        )}
      </article>
    )
  }
  return (
    <section className="sky-agent-info sky-agent-maintenance" aria-label="Maintenance">
      <h2>Maintenance</h2>
      {active.map(row)}
      {history.slice(0, 2).map(row)}
      {history.length > 2 && (
        <details>
          <summary>Earlier recoveries · {history.length - 2}</summary>
          {history.slice(2).map(row)}
        </details>
      )}
    </section>
  )
}
