import { readFile, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { broker } from '#lib/agents/broker/dispatch.ts'
import { policy, recent, savePolicy } from '#lib/agents/broker/state.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import { sleepInput, trackingFixture } from '#lib/tracking/testHelpers.ts'
import { createAppsStore, compileAppPayload } from '#lib/views/apps.ts'
import { createSaveAppTool } from '#lib/views/chatTool.ts'
import { assert, test } from '#test'
import { DatasetStore, noAccess, readOnly, type Column, type DatasetAction, type Receipt } from './mod.ts'

const agent = { key: 'atlas', registration: 'original' }
const columns: Column[] = [
  { name: 'day', type: 'date' },
  { name: 'score', type: 'number' },
  { name: 'place', type: 'text' },
]
const operationId = () => crypto.randomUUID()
const rejected = (promise: Promise<unknown>) =>
  promise.then(
    () => false,
    () => true,
  )
async function fixture() {
  const f = await trackingFixture()
  const roots = { DIR_BASE: f.root, DIR_USER_DATA: join(f.root, '.state') }
  const store = new DatasetStore(roots, f.store)
  return { ...f, tracking: f.store, store, roots, version: async () => (await store.catalog()).version }
}
for (const provider of ['sqlite', 'csv'] as const)
  test('Changes, retries, schema, undo and storage · ' + provider, async () => {
    const f = await fixture()
    try {
      const { store, roots } = f
      const create = {
        op: 'create',
        name: 'Atlas survey',
        provider,
        storage: provider === 'sqlite' ? 'state' : 'data',
        columns,
        operationId: operationId(),
      } as const
      const { id } = (await store.execute(create)) as Receipt
      const page = () => store.read({ op: 'query', id })
      const rev = async () => ({ id, operationId: operationId(), revision: (await page()).revision })
      const initial = await page()
      assert({
        given: 'a new table',
        should: 'describe its independent storage and be empty',
        actual: [initial.dataset.source, initial.rows.length],
        expected: [provider === 'sqlite' ? 'state/datasets/' + id + '.sqlite' : 'data/datasets/' + id + '.csv', 0],
      })
      const add = {
        op: 'append',
        ...(await rev()),
        values: { day: '2030-01-01', score: 0, place: 'Park, west' },
      } as const
      const receipt = await store.execute(add)
      const restart = new DatasetStore(roots)
      assert({
        given: 'a repeated request after restart',
        should: 'return the original receipt',
        actual: await restart.execute(add),
        expected: receipt,
      })
      assert({
        given: 'an old revision or changed retry',
        should: 'reject both',
        actual: await Promise.all([
          rejected(store.execute({ ...add, operationId: operationId() })),
          rejected(store.execute({ ...add, values: { score: 2 } })),
        ]),
        expected: [true, true],
      })
      const first = (await page()).rows[0]
      const edit = (await store.execute({
        op: 'update',
        ...(await rev()),
        key: first.key,
        values: { score: 5 },
      })) as Receipt
      assert({
        given: 'a partial edit',
        should: 'preserve other fields',
        actual: (await page()).rows[0].values,
        expected: { ...add.values, score: 5 },
      })
      await store.undo(id, edit.changeId)
      const del = (await store.execute({ op: 'delete', ...(await rev()), key: first.key })) as Receipt
      assert({
        given: 'a deleted row',
        should: 'remove and allow recovering it',
        actual: (await page()).total,
        expected: 0,
      })
      await store.undo(id, del.changeId)
      const schema = (await store.execute({
        op: 'schema',
        ...(await rev()),
        column: { name: 'new field', type: 'text' },
      })) as Receipt
      assert({
        given: 'a column addition',
        should: 'leave an empty field',
        actual: (await page()).rows[0].values,
        expected: { ...add.values, 'new field': null },
      })
      await store.undo(id, schema.changeId)
      assert({
        given: 'undo after reopening',
        should: 'restore both the source and the schema',
        actual: (await restart.read({ op: 'query', id })).rows,
        expected: [first],
      })
    } finally {
      await f.dispose()
    }
  })

test('A linked CSV is live across its entire history and retains original formatting on undo', async () => {
  const f = await fixture()
  try {
    const raw = '\uFEFFday,score,place\r\n1901-01-01,0,"Park,\nwest"\r\n2030-01-01,,Cafe\r\n2030-01-02,4,Cafe'
    const file = await f.put('data/survey.csv', raw)
    const { store } = f
    const link = (file: string) => store.importCsv({ name: 'Survey', operationId: operationId(), file })
    const { id } = await link('survey.csv')
    await symlink(file, join(f.root, 'data/link.csv'))
    assert({
      given: 'a second name for the same source or an unsafe path',
      should: 'refuse it',
      actual: await Promise.all(
        ['survey.csv', 'link.csv', '../other.csv', 'tracking/a.csv'].map((x) => rejected(link(x))),
      ),
      expected: [true, true, true, true],
    })
    const page = await store.read({ op: 'query', id, limit: 1 })
    const groups = await store.read({ op: 'sql', id, sql: 'SELECT place, AVG(score) FROM records GROUP BY place' })
    assert({
      given: 'more than a century of measurements, with missing values and zeros',
      should: 'page the rows and use all matching values for grouped statistics',
      actual: [page.total, page.from, page.next, groups.rows.map((x) => x.values)],
      expected: [
        3,
        '1901-01-01',
        1,
        [
          { group: 'Cafe', value: 4 },
          { group: 'Park,\nwest', value: 0 },
        ],
      ],
    })
    const filtered = await store.read({
      op: 'sql',
      id,
      sql: "SELECT score FROM records WHERE day >= '2030-01-01' AND score > 0 ORDER BY score DESC",
    })
    assert({
      given: 'a projection with comparisons',
      should: 'only include selected columns',
      actual: filtered.rows.map((x) => x.values),
      expected: [{ score: 4 }],
    })
    const invalid = [
      'select * from records; DELETE FROM records',
      'select * from sqlite_schema',
      "ATTACH 'a' AS other",
      'SELECT random() FROM records',
      'SELECT * FROM records JOIN private',
      'select * from records --',
    ]
    assert({
      given: 'SQL outside the supported grammar',
      should: 'reject every query',
      actual: await Promise.all(invalid.map((sql) => rejected(store.read({ op: 'sql', id, sql })))),
      expected: invalid.map(() => true),
    })
    const change = (await store.execute({
      op: 'update',
      id,
      operationId: operationId(),
      key: '3',
      revision: page.revision,
      values: { score: 5 },
    })) as Receipt
    assert({
      given: 'a raw edit',
      should: 'keep the BOM, newlines and untouched records',
      actual: (await readFile(file, 'utf8')).startsWith(raw.slice(0, raw.lastIndexOf('\n') + 1)),
      expected: true,
    })
    await store.undo(id, change.changeId)
    assert({ given: 'undo', should: 'restore every byte', actual: await readFile(file, 'utf8'), expected: raw })
    await f.put('data/survey.csv', raw + '\r\n2030-01-03,7,Cafe')
    assert({
      given: 'a concurrent external update',
      should: 'reject mixed pages and see the new entry on refresh',
      actual: [
        await rejected(store.read({ op: 'query', id, revision: page.revision, offset: 1 })),
        (await store.read({ op: 'query', id })).total,
      ],
      expected: [true, 4],
    })
  } finally {
    await f.dispose()
  }
})

test('Tracking stays the source of truth for history, entry validation and undo', async () => {
  const f = await fixture()
  try {
    await f.tracking.create(operationId(), sleepInput)
    await f.put('data/tracking/1901/sleep.csv', 'date, duration (hr), notes\n1901-02-03, 8, Rested\n')
    const { store } = f
    const { id } = (await store.catalog()).datasets[0]
    const page = await store.read({ op: 'query', id })
    const receipt = (await store.execute({
      op: 'append',
      id,
      revision: page.revision,
      operationId: operationId(),
      values: { date: '2030-06-18', duration: 7 },
    })) as Receipt
    assert({
      given: 'a native tracker and a new observation',
      should: 'keep old years alongside new records',
      actual: (await store.read({ op: 'query', id })).rows.map((r) => r.values.duration).sort(),
      expected: [7, 8],
    })
    await store.undo(id, receipt.changeId)
    assert({
      given: 'native undo',
      should: 'keep the old observation',
      actual: (await store.read({ op: 'query', id })).rows,
      expected: page.rows,
    })
  } finally {
    await f.dispose()
  }
})

test('Agent-created datasets survive replacement and authority follows the registration', async () => {
  const f = await fixture()
  try {
    const { store, version } = f
    const create = { op: 'create', name: 'Atlas', provider: 'sqlite', columns, operationId: operationId() } as const
    assert({
      given: 'no creation grant',
      should: 'deny creation',
      actual: await rejected(store.execute(create, agent)),
      expected: true,
    })
    await store.editAccess({ op: 'creation', agent, enabled: true, version: await version() })
    const { id } = (await store.execute(create, agent)) as Receipt
    const another = { ...agent, registration: 'replacement' }
    const read = { op: 'query', id } as const
    const page = await store.read(read, agent)
    await store.execute(
      { op: 'append', id, revision: page.revision, operationId: operationId(), values: { score: 2 } },
      agent,
    )
    assert({
      given: 'a replacement agent with the same name',
      should: 'keep existing records private',
      actual: [
        (await store.catalog(another)).datasets.length,
        await rejected(store.read(read, another)),
        page.dataset.source,
        (await store.read(read)).total,
      ],
      expected: [0, true, undefined, 1],
    })
    await store.editAccess({ op: 'transfer', id, agent: another, version: await version() })
    assert({
      given: 'explicit transfer',
      should: 'end former owner access and retain the data',
      actual: [await rejected(store.read(read, agent)), (await store.read(read, another)).total],
      expected: [true, 1],
    })
    await store.editAccess({ op: 'transfer', id, agent: null, version: await version() })
    assert({
      given: 'owner recovery',
      should: 'end the registration’s implicit access',
      actual: await rejected(store.read(read, another)),
      expected: true,
    })
  } finally {
    await f.dispose()
  }
})

test('The broker checks pauses, revisions and grant changes on one-time dataset approvals', async () => {
  const f = await fixture()
  try {
    const { store, version } = f
    const { id } = await store.importCsv({
      operationId: operationId(),
      name: 'Survey',
      csv: 'day,score\n2030-01-01,4\n',
    })
    const local = join(f.root, 'local')
    const host = {
      withAgent: async (_: string, fn: (a: typeof agent) => unknown) => fn(agent),
    } as unknown as AgentsHost
    const channel = broker(host, {
      ...agent,
      binary: '',
      owner: f.root,
      roots: { ...f.roots, DIR_SKY_LOCAL: local },
      datasetRoots: f.roots,
    })
    const request = (request: DatasetAction) => channel.request({ op: 'dataset', request })
    const page = () => store.read({ op: 'query', id })
    const grant = async (enabled: boolean) =>
      store.editAccess({
        op: 'grant',
        id,
        agent,
        rights: enabled ? { ...readOnly, update: 'review' } : noAccess,
        version: await version(),
      })
    const proposal = async () =>
      ({
        op: 'update',
        id,
        key: '1',
        revision: (await page()).revision,
        operationId: operationId(),
        values: { score: 7 },
      }) as const
    const denied = await request(await proposal())
    await grant(true)
    const input = await proposal()
    const pending = await request(input)
    const duplicate = await request(input)
    assert({
      given: 'a restricted grant and two identical requests',
      should: 'queue one approval and no writes',
      actual: [denied.ok, pending.ok, !!pending.reference, duplicate.reference, (await page()).rows[0].values.score],
      expected: [false, false, true, pending.reference, 4],
    })
    await grant(false)
    await grant(true)
    const stale = await channel.review(pending.reference!, true)
    const current = await request(await proposal())
    const accepted = await channel.review(current.reference!, true)
    const repeat = await channel.review(current.reference!, true)
    assert({
      given: 'a reissued grant',
      should: 'honor one fresh approval only',
      actual: [stale.ok, accepted.ok, repeat.ok, (await page()).rows[0].values.score],
      expected: [false, true, false, 7],
    })
    const late = await request(await proposal())
    await store.execute({ ...(await proposal()), values: { score: 9 } })
    const expired = await channel.review(late.reference!, true)
    const state = await policy(local, agent.registration)
    state.settings.paused = true
    await savePolicy(local, state)
    assert({
      given: 'a concurrent correction and a paused broker',
      should: 'prevent both stale approval and further reads',
      actual: [
        expired.ok,
        (await request({ op: 'query', id })).ok,
        (await page()).rows[0].values.score,
        JSON.stringify(await recent(local, 20)).includes('score'),
      ],
      expected: [false, false, 9, false],
    })
  } finally {
    await f.dispose()
  }
})

test('Saved apps resolve current dataset values on open and fail closed after revocation', async () => {
  const f = await fixture()
  try {
    const { store } = f
    const { id } = await store.importCsv({ name: 'Atlas', csv: 'score\n1\n', operationId: operationId() })
    const apps = createAppsStore(join(f.root, 'apps'))
    const settings = '{ "unit": "points" }'
    const saved = await apps.save({
      source: 'chat',
      title: 'Atlas',
      data: settings,
      code: 'export default function View({data}){return <p>{data.dataset.matched}</p>}',
      dataset: { op: 'query', id },
    })
    const record = (await apps.get(saved.slug))!
    const view = async () => {
      const response = await compileAppPayload(record, undefined, (q) => store.read(q))
      return response.ok ? (response.payload.data.dataset as { matched: number }).matched : null
    }
    const before = await view()
    const { revision } = await store.read({ op: 'describe', id })
    await store.execute({ op: 'append', id, revision, values: { score: 2 }, operationId: operationId() })
    const failed = await compileAppPayload(record, undefined, (q) => store.read(q, agent))
    assert({
      given: 'a live binding',
      should: 'reload its rows only for permitted readers',
      actual: [record.data, before, await view(), failed.ok],
      expected: [settings, 1, 2, false],
    })
  } finally {
    await f.dispose()
  }
})

test('An agent can publish a dashboard with independent live queries and grants', async () => {
  const f = await fixture()
  try {
    const { store, version, roots } = f
    const channel = broker(
      {
        withAgent: async (_: string, fn: (a: typeof agent) => unknown) => fn(agent),
      } as unknown as AgentsHost,
      {
        ...agent,
        binary: '',
        owner: f.root,
        roots: { ...roots, DIR_SKY_LOCAL: join(f.root, 'local') },
        datasetRoots: roots,
      },
    )
    const grant = async (id: string, read: boolean) =>
      store.editAccess({ op: 'grant', id, agent, rights: read ? readOnly : noAccess, version: await version() })
    const source = async (name: string, csv: string) => {
      const { id } = await store.importCsv({ name, csv, operationId: operationId() })
      await grant(id, true)
      return id
    }
    const distance = await source('Distance', 'km,route\n3,North\n5,West\n')
    const effort = await source('Effort', 'score\n6\n8\n')
    const fuel = await source('Fuel', 'grams\n40\n')
    const apps = createAppsStore(join(f.root, 'apps'))
    const save = createSaveAppTool(apps, { key: agent.key, name: 'Atlas' })
    const input = {
      slug: 'atlas-training',
      title: 'Atlas Training',
      code: 'export default function View({data}) {return <p>{data.datasets.effort.rows[0].value}</p>}',
      data: '{"unit":"km","datasets":{"stale":{"rows":[]}}}',
      datasets: {
        runs: { op: 'query', id: distance, columns: ['km'], limit: 1, sort: 'km', descending: true },
        effort: { op: 'aggregate', id: effort, column: 'score', fn: 'avg' },
        fuel: { op: 'query', id: fuel },
        total: { op: 'aggregate', id: distance, column: 'km', fn: 'sum' },
      },
    } satisfies Parameters<NonNullable<typeof save.execute>>[0]
    await save.execute!(input, { toolCallId: 'demo', messages: [], context: {} })
    const record = (await apps.get(input.slug))!
    const open = () =>
      compileAppPayload(
        record,
        undefined,
        async (request) => (await channel.request({ op: 'dataset', request })).dataset,
      )
    const before = await open()
    if (!before.ok) throw new Error(before.error)
    const pages = before.payload.data.datasets as Record<
      string,
      { rows: unknown[]; matched: number; next?: number; revision: string }
    >
    assert({
      given: 'three shared sources, two reads from one source and static settings',
      should: 'save the queries privately and replace stale data with bounded, projected values for each name',
      actual: [
        record.datasets,
        record.data,
        'datasets' in (await apps.list())[0],
        before.payload.data.unit,
        Object.keys(pages),
        pages.runs.rows,
        pages.runs.matched,
        pages.runs.next,
        pages.runs.revision === pages.total.revision,
        pages.effort.rows,
        pages.fuel.rows,
        pages.total.rows,
      ],
      expected: [
        input.datasets,
        '{"unit":"km"}',
        false,
        'km',
        Object.keys(input.datasets),
        [{ km: 5 }],
        2,
        1,
        true,
        [{ value: 7 }],
        [{ grams: 40 }],
        [{ value: 8 }],
      ],
    })
    await store.execute({
      op: 'append',
      id: effort,
      revision: pages.effort.revision,
      values: { score: 4 },
      operationId: operationId(),
    })
    const updated = await open()
    await grant(effort, false)
    const denied = await open()
    const changed = await apps.save({
      ...input,
      source: 'agent',
      ownerKey: agent.key,
      datasets: { ...input.datasets, effort: { ...input.datasets.effort, fn: 'max' } },
    })
    assert({
      given: 'one source changes, then loses its grant, then the agent modifies just its query',
      should: 'refresh the aggregate, withhold the entire view on revocation and version the new query',
      actual: [
        updated.ok && (updated.payload.data.datasets as typeof pages).effort.rows,
        !denied.ok && denied.error.includes('effort'),
        'payload' in denied,
        changed.revision !== record.revision,
      ],
      expected: [[{ value: 6 }], true, false, true],
    })
  } finally {
    await f.dispose()
  }
})
