import { assert, test } from '#test'
import { datasetRouteOf, datasetHref } from './routes.ts'
test('Dataset directory, new, records and tabs', () => {
  assert({
    given: 'a link with a trailing slash',
    should: 'open the dataset and access tab',
    actual: datasetRouteOf(datasetHref('Atlas-1', 'access') + '/'),
    expected: { kind: 'detail', id: 'Atlas-1', tab: 'access' },
  })
  assert({
    given: 'supported places',
    should: 'resolve each route',
    actual: ['/datasets/', '/datasets/new', '/datasets/Atlas', '/datasets/Atlas/history'].map(datasetRouteOf),
    expected: [
      { kind: 'directory' },
      { kind: 'new' },
      { kind: 'detail', id: 'Atlas', tab: 'records' },
      { kind: 'detail', id: 'Atlas', tab: 'history' },
    ],
  })
  assert({
    given: 'reserved and malformed URLs',
    should: 'return no match',
    actual: [
      '/datasets/_api',
      '/datasets/%5Fapi',
      '/datasets/%',
      '/datasets/a%2Fb',
      '/datasets/id/access/a',
      '/datasets/id/other',
      '/datasets2',
    ].map(datasetRouteOf),
    expected: Array(7).fill(null),
  })
})
