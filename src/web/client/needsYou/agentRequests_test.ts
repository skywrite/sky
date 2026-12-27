import { assert, test } from '#test'
import type { Need } from '../../../service/handler/needsYou/types.ts'
import { groupOf, requestsFor } from './agentRequests.ts'

test('Agent requests share one place with their deadline or hold and belong to the right registration', () => {
  const agent = { key: 'atlas', registration: 'current' }
  const base = {
    via: 'agents',
    agent: agent.key,
    name: 'Atlas',
    registration: agent.registration,
    kind: 'review' as const,
    version: 'one',
    urgent: false,
    line: { text: 'Review the change.', names: [] },
  }
  const page = { ...base, type: 'page', href: '/agents/atlas/settings/software' } as const
  const items: Need[] = [
    { ...page, id: 'question', action: 'Answer', requestState: 'continuing' },
    { ...base, id: 'proposal', type: 'code-review', projectName: 'Sky', reviewing: false, proposal: 'one' },
    {
      ...base,
      id: 'ask',
      type: 'assignment',
      status: 'waiting',
      requestState: 'blocked',
      work: 'plan',
      urgent: true,
      href: '/agents/atlas/work/plan',
    },
    { ...page, id: 'maintenance', requestState: 'blocked' },
    { ...page, id: 'previous', registration: 'retired' },
    { ...page, id: 'other', agent: 'raven' },
    { ...page, id: 'purchase', registration: undefined, via: 'Money', href: '/money/purchases/sample' },
    { ...page, id: 'urgent', urgent: true, requestState: 'continuing' },
    { ...page, id: 'regular', agent: undefined, via: 'decisions' },
    {
      ...base,
      id: 'approval',
      type: 'code-review',
      projectName: 'Sky',
      reviewing: true,
      proposal: 'two',
      stage: 'approval',
      requestState: 'blocked',
    },
  ]
  assert({
    given: 'a dated hold, an in-progress question, an agent purchase and two other registrations',
    should: 'keep each request in exactly one section and surface only this agent’s requests in priority order',
    actual: [items.map(groupOf), requestsFor(agent, items).map((r) => r.id)],
    expected: [
      ['agents', 'agents', 'waiting', 'waiting', 'agents', 'agents', 'agents', 'urgent', 'later', 'waiting'],
      ['ask', 'maintenance', 'approval', 'urgent', 'proposal', 'purchase', 'question'],
    ],
  })
})
