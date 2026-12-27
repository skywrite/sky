import { assert, test } from '#test'
import { agentHref, agentRouteOf, agentSettingsHref, agentWorkHref, legacyAgentPath, newAgentHref } from './routes.ts'

test('agentRouteOf: directory, builder sessions, agent tabs, settings sub-pages, work details, and non-agent paths', () => {
  assert({
    given:
      'agent URLs covering every view, settings sub-pages, trailing slashes, encoded ids, _api, and unrelated paths',
    should: 'parse each path cleanly and reject _api or other areas',
    actual: [
      '/agents',
      '/agents/',
      '/agents/new',
      '/agents/new/session-123',
      '/agents/atlas',
      '/agents/atlas/',
      '/agents/atlas/needs-you',
      '/agents/atlas/work',
      agentWorkHref('atlas', '2026-12-23_120000_Launch-Plan'),
      agentWorkHref('atlas', 'id with space'),
      '/agents/atlas/heartbeat',
      '/agents/atlas/activity',
      '/agents/atlas/money',
      '/agents/atlas/settings',
      '/agents/atlas/settings/accounts',
      '/agents/atlas/settings/purchasing',
      '/agents/atlas/settings/security',
      '/agents/atlas/settings/unknown',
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
      { kind: 'agent', key: 'atlas', tab: 'chat', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'chat', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'needs-you', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'work', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'work', assignment: '2026-12-23_120000_Launch-Plan', section: null },
      { kind: 'agent', key: 'atlas', tab: 'work', assignment: 'id with space', section: null },
      { kind: 'agent', key: 'atlas', tab: 'heartbeat', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'activity', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'money', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'settings', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'settings', assignment: null, section: 'accounts' },
      { kind: 'agent', key: 'atlas', tab: 'settings', assignment: null, section: 'purchasing' },
      { kind: 'agent', key: 'atlas', tab: 'settings', assignment: null, section: 'security' },
      { kind: 'agent', key: 'atlas', tab: 'settings', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'settings', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'chat', assignment: null, section: null },
      { kind: 'agent', key: 'atlas', tab: 'chat', assignment: null, section: null },
      null,
      null,
      null,
    ],
  })
})

test('A saved review link follows the request to its own tab', () => {
  const query = '?request=request%3Aatlas%3Aone%3Apatch'
  assert({
    given: 'a review opened from Work and its new canonical link',
    should: 'redirect just the old link with the same request selected',
    actual: [legacyAgentPath('/agents/atlas/work', query), legacyAgentPath('/agents/atlas/needs-you', query)],
    expected: ['/agents/atlas/needs-you' + query, null],
  })
})

test('agent URL builders produce canonical path-based addresses', () => {
  assert({
    given: 'agent tabs, settings sections, assignment ids, and builder session options',
    should: 'build clean path URLs without query-based views or resource ids',
    actual: [
      agentHref('atlas'),
      agentHref('atlas', 'needs-you'),
      agentHref('atlas', 'work'),
      agentHref('atlas', 'heartbeat'),
      agentHref('atlas', 'activity'),
      agentHref('atlas', 'settings'),
      agentSettingsHref('atlas'),
      agentSettingsHref('atlas', 'software'),
      agentWorkHref('atlas'),
      agentWorkHref('atlas', 'brief-1'),
      newAgentHref(),
      newAgentHref({ step: 'outcome', fresh: true }),
      newAgentHref({ session: 'setup-1', step: 'review', revision: 2 }),
      newAgentHref({ collections: ['col-1', 'col-2'] }),
    ],
    expected: [
      '/agents/atlas',
      '/agents/atlas/needs-you',
      '/agents/atlas/work',
      '/agents/atlas/heartbeat',
      '/agents/atlas/activity',
      '/agents/atlas/settings',
      '/agents/atlas/settings',
      '/agents/atlas/settings/software',
      '/agents/atlas/work',
      '/agents/atlas/work/brief-1',
      '/agents/new',
      '/agents/new?step=outcome&fresh=1',
      '/agents/new/setup-1?step=review&revision=2',
      '/agents/new?collection=col-1&collection=col-2',
    ],
  })
})

test('legacyAgentPath normalizes retired query and profile links to canonical path URLs', () => {
  assert({
    given: 'legacy ?tab=, ?assignment=, ?session=, /profile, /chat, and already-canonical URLs',
    should: 'rewrite only retired links while preserving secondary parameters',
    actual: [
      legacyAgentPath('/agents/atlas', '?tab=profile'),
      legacyAgentPath('/agents/atlas', '?tab=settings'),
      legacyAgentPath('/agents/atlas/profile', ''),
      legacyAgentPath('/agents/atlas', '?tab=work'),
      legacyAgentPath('/agents/atlas', '?tab=activity'),
      legacyAgentPath('/agents/atlas', '?tab=chat'),
      legacyAgentPath('/agents/atlas', '?assignment=brief-1'),
      legacyAgentPath('/agents/atlas', '?tab=work&assignment=brief-1'),
      legacyAgentPath('/agents/atlas/chat', ''),
      legacyAgentPath('/agents/new', '?session=setup-1&step=1&revision=2'),
      legacyAgentPath('/agents/atlas', ''),
      legacyAgentPath('/agents/atlas/settings', ''),
      legacyAgentPath('/agents/atlas/settings/accounts', ''),
      legacyAgentPath('/agents/new/setup-1', '?step=1'),
      legacyAgentPath('/agents/atlas', '?tab=other'),
      legacyAgentPath('/projects/atlas', '?tab=work'),
    ],
    expected: [
      '/agents/atlas/settings',
      '/agents/atlas/settings',
      '/agents/atlas/settings',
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
      null,
    ],
  })
})
