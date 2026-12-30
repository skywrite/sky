import { assert, test } from '#test'
import {
  appHref,
  APPS_HREF,
  appsRouteOf,
  appStageHref,
  appTargetHref,
  formatAppUpdated,
  presentationSessionKey,
  slidesHref,
  slidesRouteOf,
  slidesStageHref,
} from './routes.ts'

test('appsRouteOf parses shelf, kept app slugs, trailing slashes, and rejects _api or unrelated paths', () => {
  assert({
    given: 'various /apps and non-/apps pathnames',
    should: 'resolve canonical routes and return null for _api or other sections',
    actual: [
      APPS_HREF,
      '/apps/',
      '/apps/weekly-cut',
      '/apps/weekly-cut/',
      '/apps/weekly-cut/stage',
      '/apps/_api',
      '/apps/_api/kept/weekly-cut',
      '/apps/%E0%A4%A',
      '/agents/atlas/apps',
      '/projects/atlas',
    ].map(appsRouteOf),
    expected: [
      { kind: 'shelf' },
      { kind: 'shelf' },
      { kind: 'kept', slug: 'weekly-cut' },
      { kind: 'kept', slug: 'weekly-cut' },
      { kind: 'kept-stage', slug: 'weekly-cut' },
      null,
      null,
      null,
      null,
      null,
    ],
  })
})

test('slidesRouteOf parses deck and stage paths and rejects _api or bare /slides', () => {
  assert({
    given: 'various /slides pathnames',
    should: 'resolve deck and deck-stage routes and ignore /slides or /slides/_api',
    actual: [
      '/slides',
      '/slides/',
      '/slides/q1-plan',
      '/slides/q1-plan/',
      '/slides/q1-plan/stage',
      '/slides/_api',
      '/slides/_api/deck',
      '/apps/q1-plan',
    ].map(slidesRouteOf),
    expected: [
      null,
      null,
      { kind: 'deck', slug: 'q1-plan' },
      { kind: 'deck', slug: 'q1-plan' },
      { kind: 'deck-stage', slug: 'q1-plan' },
      null,
      null,
      null,
    ],
  })
  assert({
    given: 'a slide deck slug',
    should: 'build canonical /slides/<slug> and /slides/<slug>/stage URLs',
    actual: [slidesHref('q1-plan'), slidesStageHref('q1-plan')],
    expected: ['/slides/q1-plan', '/slides/q1-plan/stage'],
  })
})

test('appHref and appTargetHref build canonical paths for Sky and Agent apps', () => {
  assert({
    given: 'kept Sky apps and agent-owned apps',
    should: 'route Sky apps to /apps/<slug> and agent apps to /agents/<key>/apps/<slug>',
    actual: [
      appHref(),
      appHref('cash-runway'),
      appStageHref('cash-runway'),
      appTargetHref({ slug: 'cash-runway' }),
      appTargetHref({ slug: 'weekly-cut', ownerKey: 'atlas' }),
      appTargetHref({ slug: 'weekly-cut', ownerKey: 'atlas', origin: 'kept' }),
      presentationSessionKey('cash-runway'),
      presentationSessionKey('weekly-cut', 'atlas'),
    ],
    expected: [
      '/apps',
      '/apps/cash-runway',
      '/apps/cash-runway/stage',
      '/apps/cash-runway',
      '/agents/atlas/apps/weekly-cut',
      '/apps/weekly-cut',
      'kept:cash-runway',
      'agent:atlas:weekly-cut',
    ],
  })
})

test('formatAppUpdated formats UTC ISO, offset ISO, and ZonedDateTime timestamps cleanly', () => {
  assert({
    given: 'older ISO UTC, offset ISO, and ZonedDateTime timestamps',
    should: 'format readable month and day instead of falling back',
    actual: [
      formatAppUpdated('2025-04-01T09:50:00Z'),
      formatAppUpdated('2025-11-18 14:20:00 -06:00'),
      formatAppUpdated('2025-07-04 08:15 America/Chicago'),
      formatAppUpdated('2025-04-01 10:00 UTC'),
    ],
    expected: ['Updated Apr 1', 'Updated Nov 18', 'Updated Jul 4', 'Updated Apr 1'],
  })
})
