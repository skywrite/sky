import { join } from 'node:path'
import { trackingFixture } from '#lib/tracking/testHelpers.ts'
import { assert, test } from '#test'
import { DatasetStore, type Page } from './mod.ts'
import { datasetApproval, datasetApprovals, datasetTools, chatDatasetLookup } from './tools.ts'

test('Chat resolves typed records and previews changes', async () => {
  const f = await trackingFixture()
  try {
    const roots = { DIR_BASE: f.root, DIR_USER_DATA: join(f.root, '.data') }
    const store = new DatasetStore(roots, f.store)
    await f.put('data/atlas.csv', 'day, score, location\n1901-01-01, 0, "East, west"\n2030-01-01, 8, Park\n')
    const files = await store.notebookCsvs()
    const { id } = await store.importCsv({ name: 'Atlas', operationId: 'link', file: 'atlas.csv' })
    const lookup = chatDatasetLookup(roots)
    const tools = datasetTools(lookup)
    const options = { toolCallId: 'demo', messages: [], context: {} }
    const page = (await tools.dataset_query.execute!({ id, sort: 'day', limit: 1 }, options)) as Page
    assert({
      given: 'a connected CSV with spaces and quoted fields',
      should: 'offer it once and return only authorized data without grant details or paths',
      actual: [
        files,
        await store.notebookCsvs(),
        page.total,
        page.next,
        page.rows[0].values,
        page.dataset.source,
        page.dataset.grants,
        page.history,
      ],
      expected: [
        ['atlas.csv'],
        [],
        2,
        1,
        { day: '1901-01-01', score: 0, location: 'East, west' },
        undefined,
        undefined,
        undefined,
      ],
    })
    const input = { id, key: page.rows[0].key, revision: page.revision, operationId: 'correct', values: { score: 2 } }
    const review = await datasetApproval(roots, 'dataset_update', input)
    assert({
      given: 'a proposed correction',
      should: 'show the existing row, the new value and require one-time approval for each owner write',
      actual: [
        review?.[0],
        review?.[1].includes('"score": 0'),
        review?.[1].includes('"score": 2'),
        Object.keys(datasetApprovals).sort(),
        (await store.read({ op: 'query', id })).rows[0].values.score,
      ],
      expected: [
        'Atlas',
        true,
        true,
        ['dataset_add_column', 'dataset_append', 'dataset_create', 'dataset_delete', 'dataset_update'],
        0,
      ],
    })
    await tools.dataset_update.execute!(input, options)
  } finally {
    await f.dispose()
  }
})
