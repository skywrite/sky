import { join } from 'node:path'
import { asSchema } from 'ai'
import { trackingFixture } from '#lib/tracking/testHelpers.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import { createRenderViewTool, createSaveAppTool } from '#lib/views/chatTool.ts'
import { assert, test } from '#test'
import { DatasetStore, type Page, type ViewQuery } from './mod.ts'
import { datasetApproval, datasetApprovals, datasetTools, chatDatasetLookup } from './tools.ts'

test('Chat validates dataset names locally without publishing Unicode regexes to OpenAI', async () => {
  const tools = {
    render_view: createRenderViewTool(),
    save_app: createSaveAppTool(createAppsStore('apps'), { key: 'atlas', name: 'Atlas' }),
    ...datasetTools(async () => undefined),
  }
  const invalid: string[] = []
  for (const [name, tool] of Object.entries(tools)) {
    const schema = await asSchema<unknown>(tool.inputSchema).jsonSchema
    if (/\\[pP]\{/.test(JSON.stringify(schema))) invalid.push(name)
  }
  assert({
    given: 'the tool schemas sent before the model decides whether to use a dataset',
    should: 'omit Unicode property escapes even in nested queries and record keys',
    actual: invalid,
    expected: [],
  })

  const view = asSchema(tools.render_view.inputSchema)
  const accepts = async (column: string) => {
    const dataset = { op: 'query', id: 'atlas', columns: [column] }
    return (await view.validate!({ title: 'Atlas', code: 'export default () => null', dataset })).success
  }
  assert({
    given: 'a Unicode column name, an embedded newline and a hidden formatting character',
    should: 'accept only the ordinary name',
    actual: [await accepts('Café ☕'), await accepts('A\nB'), await accepts('A\u200bB')],
    expected: [true, false, false],
  })
})

test('Chat resolves typed records, previews changes and sends a bounded snapshot to a view', async () => {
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
    const query: ViewQuery = { op: 'aggregate', id, fn: 'avg', column: 'score' }
    const code = 'export default function View({data}) {return <p>{data.dataset.rows[0].value}</p>}'
    const render = async (keep: boolean) =>
      await createRenderViewTool(undefined, lookup, keep).execute!({ title: 'Atlas', code, dataset: query }, options)
    const owner = await render(true)
    const guest = await render(false)
    if (!('view' in owner) || !owner.view || !('view' in guest) || !guest.view)
      throw new Error('Expected rendered snapshots.')
    const snapshot = JSON.parse(guest.view.data!)
    assert({
      given: 'a dataset-backed view',
      should: 'keep the live query only for owner Chat and omit row keys, paths and grants from the frame',
      actual: [
        owner.view.dataset,
        guest.view.dataset,
        snapshot.dataset.rows,
        snapshot.dataset.matched,
        snapshot.dataset.dataset,
      ],
      expected: [query, undefined, [{ value: 5 }], 1, undefined],
    })
  } finally {
    await f.dispose()
  }
})
