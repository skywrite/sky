import { asSchema } from 'ai'
import type { ViewQuery } from '#lib/datasets/protocol.ts'
import { assert, test } from '#test'
import { createAppsStore } from './apps.ts'
import { createRenderViewTool, createSaveAppTool } from './chatTool.ts'
import { resolveViewData, type ViewBindings } from './dataset.ts'

const routes: ViewQuery = { op: 'query', id: 'atlas' }
const count: ViewQuery = { op: 'aggregate', id: 'orbit', fn: 'count' }
const code = 'export default function View({data}) {return <p>{data.datasets.trips.matched}</p>}'
const options = { toolCallId: 'atlas', messages: [], context: {} }
const page = { rows: [{ key: '1', values: { km: 3 } }], matched: 1, warnings: [], revision: '1'.repeat(64) }

test('Chat and App tools only accept named queries and aggregates', async () => {
  const render = asSchema(createRenderViewTool().inputSchema)
  const save = asSchema(createSaveAppTool(createAppsStore('apps'), { key: 'atlas', name: 'Atlas' }).inputSchema)
  const accepts = async (datasets: unknown) => {
    const input = { title: 'Atlas', code, datasets }
    return [(await render.validate!(input)).success, (await save.validate!({ ...input, slug: 'atlas' })).success]
  }
  const forged = { trips: routes, edit: { op: 'delete', id: 'orbit' } }
  let calls = 0
  const result = await resolveViewData({ datasets: forged } as ViewBindings, async () => {
    calls++
    return page
  })
  assert({
    given: 'empty, unsafe, write and SQL requests alongside valid reads',
    should: 'validate the whole map before any lookup, including when invoked outside the tool schemas',
    actual: [
      await accepts({ trips: routes, total: count }),
      await accepts({}),
      await accepts({ constructor: routes }),
      await accepts({ trips: routes, 'bad.name': count }),
      await accepts(forged),
      await accepts({ raw: { op: 'sql', id: 'orbit', sql: 'SELECT * FROM records' } }),
      result.ok,
      calls,
    ],
    expected: [[true, true], [false, false], [false, false], [false, false], [false, false], [false, false], false, 0],
  })
})

test('A guest view can combine the original binding with named reads without transferring its grants', async () => {
  const input = { title: 'Atlas', code, data: '[1,2]', dataset: count, datasets: { trips: routes } }
  const lookup = async (q: ViewQuery) =>
    q.op === 'query' ? page : { ...page, rows: [{ key: '2', values: { value: 12 } }] }
  const output = await createRenderViewTool(undefined, lookup).execute!(input, options)
  if (!('view' in output) || !output.view) throw new Error('Expected an inline snapshot.')
  const data = JSON.parse(output.view.data!)
  assert({
    given: 'an agent rendering both query formats and a static array',
    should: 'include only row values and page metadata in the snapshot, keeping all live bindings private',
    actual: [output.view.dataset, output.view.datasets, data.value, data.dataset.rows, data.datasets.trips],
    expected: [
      undefined,
      undefined,
      [1, 2],
      [{ value: 12 }],
      { rows: [{ km: 3 }], matched: 1, revision: page.revision },
    ],
  })
})

test('A failed or oversized read never publishes a partial dashboard', async () => {
  const input = { title: 'Atlas', code, datasets: { trips: routes, total: count } }
  let published = 0
  const render = createRenderViewTool(
    () => published++,
    async (q) => (q.id === 'orbit' ? { ...page, warnings: ['Missing data'] } : page),
    true,
  )
  const warned = await render.execute!(input, options)
  const large = {
    ...page,
    rows: Array.from({ length: 14 }, (_, i) => ({ key: String(i), values: { notes: 'a'.repeat(10000) } })),
  }
  const tooBig = await resolveViewData(input, async () => large)
  assert({
    given: 'a warning on a second source or two pages that exceed the combined budget',
    should: 'identify the failed query or suggest reducing results and skip publishing',
    actual: [
      'error' in warned && warned.error.includes('total'),
      published,
      !tooBig.ok && tooBig.error.includes('fewer'),
    ],
    expected: [true, 0, true],
  })
})
