import type { AgentSummary } from '#lib/agents/types.ts'
import type { Need } from '../../../service/handler/needsYou/types.ts'

export function isAgentRequest(need: Need) {
  return 'agent' in need && Boolean(need.agent)
}

export function waitingOnOwner(need: Need) {
  return need.requestState === 'blocked'
}

/** A request can need an answer without stopping the agent or having a deadline. */
export function groupOf(need: Need) {
  if (waitingOnOwner(need)) return 'waiting'
  if (need.urgent) return 'urgent'
  if (isAgentRequest(need)) return 'agents'
  return 'later'
}

function priority(need: Need) {
  if (need.type === 'browser') return -1
  if (waitingOnOwner(need)) return need.urgent ? 0 : need.limit ? 0.5 : 1
  if (need.urgent) return 2
  return need.requestState === 'continuing' ? 4 : 3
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

export function interactiveReview(need: Need): need is Extract<Need, { type: 'assignment' }> & { hasView: true } {
  return need.type === 'assignment' && !need.requestApp && !!need.hasView && need.status !== 'failed'
}

const sectionNames = [
  'Browser Verification',
  'Ready for Review',
  'Approvals',
  'Questions',
  'Problems',
  'Improvements',
] as const

function sectionOf(need: Need): (typeof sectionNames)[number] {
  if (need.type === 'browser') return 'Browser Verification'
  if (need.type === 'code-review' || need.requestCategory === 'improvement') return 'Improvements'
  if (need.requestCategory === 'problem' || (need.type === 'assignment' && need.status === 'failed')) return 'Problems'
  if (interactiveReview(need) || (need.type === 'assignment' && need.requestApp)) return 'Ready for Review'
  if (
    need.requestCategory === 'approval' ||
    need.via === 'Money' ||
    (need.type === 'assignment' && need.status === 'review')
  )
    return 'Approvals'
  return 'Questions'
}

/** Put interactive work first. Keep the priority order of requestsFor inside each section. */
export function requestSections(requests: Need[]) {
  const sections = Map.groupBy(requests, sectionOf)
  return sectionNames.flatMap((title) => {
    const items = sections.get(title)
    return items ? [{ title, items }] : []
  })
}
