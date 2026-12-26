import type { AgentSummary } from '#lib/agents/types.ts'
import type { Need } from '../../../service/handler/needsYou/types.ts'

export function isAgentRequest(need: Need) {
  return 'agent' in need && Boolean(need.agent)
}

export function waitingOnOwner(need: Need) {
  return (
    (need.type === 'assignment' && need.status === 'waiting') ||
    (need.type === 'page' && need.blocked) ||
    (need.type === 'code-review' && need.stage === 'approval')
  )
}

/** A request can need an answer without stopping the agent or having a deadline. */
export function groupOf(need: Need) {
  if (waitingOnOwner(need)) return 'waiting'
  if (need.urgent) return 'urgent'
  if (isAgentRequest(need)) return 'agents'
  return 'later'
}

function priority(need: Need) {
  if (waitingOnOwner(need)) return 0
  if (need.urgent) return 1
  if (need.type === 'page' && need.action === 'Answer') return 3
  return 2
}

export const byPriority = (a: Need, b: Need) => priority(a) - priority(b)

/** The owner's copy of a code proposal remains available while the machine is offline. */
export function requestsFor(agent: Pick<AgentSummary, 'key' | 'registration'>, rows: Need[]) {
  return rows
    .filter(
      (row) =>
        'agent' in row &&
        row.agent === agent.key &&
        (row.registration === agent.registration || (row.via === 'Money' && !row.registration)),
    )
    .sort(byPriority)
}
