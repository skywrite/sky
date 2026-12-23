import { assert, test } from '#test'
import { agentHref, agentRouteOf, agentWorkHref, legacyAgentPath, newAgentHref } from './routes.ts'

test('agentRouteOf: directory, builder sessions, agent tabs, work details, and non-agent paths', () => {
  assert({
    given: 'agent URLs covering every view, trailing slashes, encoded ids, _api, and unrelated paths',
    should: 'parse each path cleanly and reject _api or other areas',
    actual: [
      '/agents',
      '/agents/',
      '/agents/new',
      '/agents/new/session-123',
      '/agents/atlas',
      '/agents/atlas/',
      '/agents/atlas/work',
      agentWorkHref('atlas', '2026-12-23_120000_Launch-Plan'),
      agentWorkHref('atlas', 'id with space'),
      '/agents/atlas/activity',
      '/agents/atlas/profile',
      '/agents/atlas/chat',
      '/agents/atlas/unknown',
      '/agents/_api',
      '/agents/_api/atlas/chat',
      '/projects/atlas',
    ].map(agentRouteOf),
    expected: [
      { kind: 'list' },
      { kind: 'list' },
      { kind: 'new', session: null },
      { kind: 'new', session: 'session-123' },
      { kind: 'agent', key: 'atlas', tab: 'chat', assignment: null },
      { kind: 'agent', key: 'atlas', tab: 'chat', assignment: null },
      { kind: 'agent', key: 'atlas', tab: 'work', assignment: null },
      { kind: 'agent', key: 'atlas', tab: 'work', assignment: '2026-12-23_120000_Launch-Plan' },
      { kind: 'agent', key: 'atlas', tab: 'work', assignment: 'id with space' },
      { kind: 'agent', key: 'atlas', tab: 'activity', assignment: null },
      { kind: 'agent', key: 'atlas', tab: 'profile', assignment: null },
      { kind: 'agent', key: 'atlas', tab: 'chat', assignment: null },
      { kind: 'agent', key: 'atlas', tab: 'chat', assignment: null },
      null,
      null,
      null,
    ],
  })
})

test('agent URL builders produce canonical path-based addresses', () => {
  assert({
    given: 'agent tabs, assignment ids, and builder session options',
    should: 'build clean path URLs without query-based views or resource ids',
    actual: [
      agentHref('atlas'),
      agentHref('atlas', 'work'),
      agentHref('atlas', 'activity'),
      agentHref('atlas', 'profile'),
      agentWorkHref('atlas'),
      agentWorkHref('atlas', 'brief-1'),
      newAgentHref(),
      newAgentHref({ step: 'outcome', fresh: true }),
      newAgentHref({ session: 'setup-1', step: 'review', revision: 2 }),
      newAgentHref({ collections: ['col-1', 'col-2'] }),
    ],
    expected: [
      '/agents/atlas',
      '/agents/atlas/work',
      '/agents/atlas/activity',
      '/agents/atlas/profile',
      '/agents/atlas/work',
      '/agents/atlas/work/brief-1',
      '/agents/new',
      '/agents/new?step=outcome&fresh=1',
      '/agents/new/setup-1?step=review&revision=2',
      '/agents/new?collection=col-1&collection=col-2',
    ],
  })
})

test('legacyAgentPath normalizes retired query links to canonical path URLs', () => {
  assert({
    given: 'legacy ?tab=, ?assignment=, ?session=, /chat, and already-canonical URLs',
    should: 'rewrite only retired links while preserving secondary parameters',
    actual: [
      legacyAgentPath('/agents/atlas', '?tab=profile'),
      legacyAgentPath('/agents/atlas', '?tab=work'),
      legacyAgentPath('/agents/atlas', '?tab=activity'),
      legacyAgentPath('/agents/atlas', '?tab=chat'),
      legacyAgentPath('/agents/atlas', '?assignment=brief-1'),
      legacyAgentPath('/agents/atlas', '?tab=work&assignment=brief-1'),
      legacyAgentPath('/agents/atlas/chat', ''),
      legacyAgentPath('/agents/new', '?session=setup-1&step=1&revision=2'),
      legacyAgentPath('/agents/atlas', ''),
      legacyAgentPath('/agents/atlas/profile', ''),
      legacyAgentPath('/agents/new/setup-1', '?step=1'),
      legacyAgentPath('/agents/atlas', '?tab=other'),
      legacyAgentPath('/projects/atlas', '?tab=work'),
    ],
    expected: [
      '/agents/atlas/profile',
      '/agents/atlas/work',
      '/agents/atlas/activity',
      '/agents/atlas',
      '/agents/atlas/work/brief-1',
      '/agents/atlas/work/brief-1',
      '/agents/atlas',
      '/agents/new/setup-1?step=1&revision=2',
      null,
      null,
      null,
      null,
      null,
    ],
  })
})
