import { assert, test } from '#test'
import type { Need } from '../../../service/handler/needsYou/types.ts'
import { groupOf, requestsFor, requestSections } from './agentRequests.ts'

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

test('The agent tab leads with interactive work and preserves every hold and approval', () => {
  const work = {
    name: 'Atlas',
    agent: 'atlas',
    registration: 'current',
    via: 'agents',
    type: 'assignment',
    work: 'sample',
    href: '/agents/atlas/work/sample',
    version: 'one',
    kind: 'direction',
    urgent: false,
    status: 'waiting',
    line: { text: 'Choose a sample.', names: [] as Need['line']['names'] },
  } as const
  const rows: Need[] = [
    { ...work, id: 'repair', status: 'review', requestCategory: 'problem' },
    { ...work, id: 'proposal', type: 'code-review', projectName: 'Sky', reviewing: false, proposal: 'one' },
    { ...work, id: 'draft', status: 'review', requestCategory: 'approval' },
    { ...work, id: 'question', requestCategory: 'decision' },
    { ...work, id: 'failure', status: 'failed', hasView: true },
    { ...work, id: 'held', hasView: true, requestState: 'blocked' },
    { ...work, id: 'optional', hasView: true, status: 'invitation', requestState: 'continuing' },
    { ...work, id: 'permission', type: 'page', requestCategory: 'approval', action: 'Review' },
  ]
  assert({
    given: 'reviews, approvals, a plain question, repairs and a code change from the same agent',
    should: 'show each once, in a predictable section, preserving priority within sections',
    actual: requestSections(rows).map(({ title, items }) => [title, items.map((item) => item.id)]),
    expected: [
      ['Ready for Review', ['held', 'optional']],
      ['Approvals', ['draft', 'permission']],
      ['Questions', ['question']],
      ['Problems', ['repair', 'failure']],
      ['Improvements', ['proposal']],
    ],
  })
})
