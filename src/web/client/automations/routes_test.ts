import { assert, test } from '#test'
import { automationDetailHref, automationRouteOf, automationsHref, newAutomationHref } from './routes.ts'

test('automationRouteOf - parses overview, new, draft, and detail paths safely', () => {
  assert({
    given: 'valid automation routes including trailing slashes and encoded segments',
    should: 'return typed route objects',
    actual: [
      automationRouteOf('/automations'),
      automationRouteOf('/automations/'),
      automationRouteOf('/automations/new'),
      automationRouteOf('/automations/new/'),
      automationRouteOf('/automations/new/draft-123'),
      automationRouteOf('/automations/new/draft-123/'),
      automationRouteOf('/automations/morning-recaps'),
      automationRouteOf('/automations/morning-recaps/'),
    ],
    expected: [
      { view: 'overview' },
      { view: 'overview' },
      { view: 'new', draftId: null },
      { view: 'new', draftId: null },
      { view: 'new', draftId: 'draft-123' },
      { view: 'new', draftId: 'draft-123' },
      { view: 'detail', name: 'morning-recaps' },
      { view: 'detail', name: 'morning-recaps' },
    ],
  })
})

test('automationRouteOf - rejects _api paths, malformed URI encoding, and nested unknown paths', () => {
  assert({
    given: 'api paths, invalid encodings, and unrelated routes',
    should: 'return null without throwing',
    actual: [
      automationRouteOf('/automations/_api'),
      automationRouteOf('/automations/_api/status'),
      automationRouteOf('/automations/new/_api'),
      automationRouteOf('/automations/%E0%A4%A'),
      automationRouteOf('/automations/morning-recaps/extra'),
      automationRouteOf('/projects'),
    ],
    expected: [null, null, null, null, null, null],
  })
})

test('URL builders produce clean path-segment URLs', () => {
  assert({
    given: 'automation route builders',
    should: 'build encoded path-segment URLs without query parameters',
    actual: [
      automationsHref(),
      newAutomationHref(),
      newAutomationHref('draft-1'),
      automationDetailHref('morning-recaps'),
    ],
    expected: ['/automations', '/automations/new', '/automations/new/draft-1', '/automations/morning-recaps'],
  })
})
