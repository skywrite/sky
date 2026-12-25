import { assert, test } from '#test'
import { moneyHref, moneyRouteOf, normalizeMoneyPath } from './routes.ts'

test('moneyRouteOf parses 3-tab paths, detail records, trailing slashes, and rejects _api safely', () => {
  assert({
    given: 'valid, trailing-slash, malformed, retired, and _api Money paths',
    should: 'resolve clean typed routes without throwing or matching _api',
    actual: [
      moneyRouteOf('/money'),
      moneyRouteOf('/money/'),
      moneyRouteOf('/money/purchases/2026-12-24_120000_Desk-Lamp'),
      moneyRouteOf('/money/methods'),
      moneyRouteOf('/money/profiles'),
      moneyRouteOf('/money/profiles/everyday'),
      moneyRouteOf('/money/agents'),
      moneyRouteOf('/money/agents/shopper'),
      moneyRouteOf('/money/_api'),
      moneyRouteOf('/money/_api/workspace'),
      moneyRouteOf('/money/purchases/_api'),
      moneyRouteOf('/money/purchases/%E0%A4%A'),
      moneyRouteOf('/money/wallets'),
      moneyRouteOf('/other'),
    ],
    expected: [
      { section: 'activity', id: null },
      { section: 'activity', id: null },
      { section: 'purchases', id: '2026-12-24_120000_Desk-Lamp' },
      { section: 'methods', id: null },
      { section: 'methods', id: null },
      { section: 'methods', id: null },
      { section: 'agents', id: null },
      { section: 'agents', id: 'shopper' },
      null,
      null,
      null,
      { section: 'activity', id: null },
      { section: 'methods', id: null },
      null,
    ],
  })
})

test('moneyHref and normalizeMoneyPath build clean path URLs and redirect retired paths', () => {
  assert({
    given: 'Money sections, record IDs, and retired routes',
    should: 'produce path-based URLs and normalize legacy bookmarks cleanly',
    actual: [
      moneyHref('activity'),
      moneyHref('purchases', 'ord-1'),
      moneyHref('methods'),
      moneyHref('agents', 'shopper'),
      normalizeMoneyPath('/money/wallets'),
      normalizeMoneyPath('/money/profiles'),
      normalizeMoneyPath('/money/profiles/everyday'),
      normalizeMoneyPath('/money/sales'),
      normalizeMoneyPath('/money/payments'),
      normalizeMoneyPath('/money/commitments'),
      normalizeMoneyPath('/money/things'),
      normalizeMoneyPath('/money/methods'),
    ],
    expected: [
      '/money',
      '/money/purchases/ord-1',
      '/money/methods',
      '/money/agents/shopper',
      '/money/methods',
      '/money/methods',
      '/money/methods',
      '/money',
      '/money',
      '/money',
      '/money',
      null,
    ],
  })
})
