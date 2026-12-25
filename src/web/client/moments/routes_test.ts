import { assert, test } from '#test'
import { momentHref, momentHrefOf, momentRouteOf, NEW_MOMENT } from './routes.ts'

test('momentRouteOf parses valid moment paths and rejects invalid ones safely', () => {
  assert({
    given: 'valid, trailing-slash, encoded, _api, and malformed moment URLs',
    should: 'parse valid routes cleanly and return null for invalid or _api paths',
    actual: [
      momentRouteOf('/2026-06-14/moments/new'),
      momentRouteOf('/2026-06-14/moments/Kite-Afternoon/'),
      momentRouteOf('/2026-06-14/moments/Park%20Walk'),
      momentRouteOf('/2026-06-14/moments/_api'),
      momentRouteOf('/2026-06-14/moments/..'),
      momentRouteOf('/2026-99-99/moments/Kite-Afternoon'),
      momentRouteOf('/2026-02-30/moments/Kite-Afternoon'),
      momentRouteOf('/2026-06-14/moments/%E0%A4%A'),
      momentRouteOf('/2026-06-14/notes/Kite-Afternoon'),
    ],
    expected: [
      { ymd: '2026-06-14', slug: NEW_MOMENT },
      { ymd: '2026-06-14', slug: 'Kite-Afternoon' },
      { ymd: '2026-06-14', slug: 'Park Walk' },
      null,
      null,
      null,
      null,
      null,
      null,
    ],
  })
})

test('momentHrefOf converts notebook moment paths into canonical URLs', () => {
  assert({
    given: 'moment paths in both W## and legacy layouts, plus a non-moment path',
    should: 'build /<ymd>/moments/<slug> for moments and return null otherwise',
    actual: [
      momentHrefOf('time/2026/W24/06-14/actions/moments/Kite-Afternoon.md'),
      momentHrefOf('time/2026/06/08-14/06-14/actions/moments/Kite Afternoon.md'),
      momentHrefOf('time/2026/W24/06-14/actions/notes/Kite-Afternoon.md'),
      momentHref('2026-06-14', 'Kite-Afternoon'),
    ],
    expected: [
      '/2026-06-14/moments/Kite-Afternoon',
      '/2026-06-14/moments/Kite%20Afternoon',
      null,
      '/2026-06-14/moments/Kite-Afternoon',
    ],
  })
})
