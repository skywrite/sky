import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import {
  ActivitySchema,
  type Workstream,
  WorkstreamError,
  type WorkstreamRecord,
  type WorkstreamReport,
} from '#lib/workstreams/types.ts'
import { assert, test } from '#test'
import { createWorkstreamRoutes } from './mod.ts'

const NOW = '2025-03-15 12:08'
const LOCAL = '2025-03-15 07:08:09'

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workstream-lifecycle-route-'))
  let now = NOW
  let local = LOCAL
  const store = new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root, () =>
    now.slice(0, 10),
  )
  const app = createWorkstreamRoutes({
    store,
    now: () => now,
    identityTime: () => local,
    today: () => now.slice(0, 10),
    draft: async () => ({}),
    planDay: async (id) => (await store.get(id))!,
  })
  const send = (url: string, body: unknown, method = 'POST') =>
    app.request(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const report = async () => (await (await app.request('/status')).json()) as WorkstreamReport
  return {
    root,
    store,
    send,
    report,
    advance: () => {
      now = '2025-03-16 15:20'
      local = '2025-03-16 10:20:31'
    },
    clean: () => rm(root, { recursive: true, force: true }),
  }
}

function interruptNextWrite(store: WorkstreamStore, id: string): void {
  const put = store.put.bind(store)
  let interrupt = true
  store.put = async (work, revision) => {
    if (work.id === id && interrupt) {
      interrupt = false
      throw new WorkstreamError('Interrupted before the parent update.', 503)
    }
    return put(work, revision)
  }
}

test('create assigns readable local-time ids and stays idempotent across concurrent retries, later edits, and deletion', async () => {
  const f = await fixture()
  try {
    const body = {
      requestId: 'capture-atlas',
      title: 'Prepare Atlas Partner Pilot Launch Materials Together',
      outcome: 'Agree a useful pilot.',
      sky: { mode: 'assist' },
    }
    const [r1, r2] = await Promise.all([f.send('/create', body), f.send('/create', body)])
    const created = (await r1.json()) as WorkstreamRecord
    const dup = (await r2.json()) as WorkstreamRecord
    const renamed = await f.store.put({ ...created, title: 'A revised pilot outcome' }, created.revision)
    const current = renamed
    f.advance()
    const retry = await f.send('/create', body)
    const replay = (await retry.json()) as WorkstreamRecord
    await f.store.delete(current.id, current.revision)
    const deletedRetry = await f.send('/create', body)

    assert({
      given: 'concurrent captures, a later rename and clock advance, and a retry after delete',
      should:
        'create one readable workstream with no execution settings, replay current state, and refuse recreation after delete',
      actual: [
        [r1.status, r2.status].sort(),
        created.id,
        dup.id === created.id,
        retry.status,
        replay.id === created.id && replay.title === 'A revised pilot outcome' && replay.revision === current.revision,
        replay.sky,
        deletedRetry.status,
        (await f.store.list()).length,
      ],
      expected: [
        [200, 201],
        '2025-03-15_07-08-09_Prepare-Atlas-Partner-Pilot-Launch-Materials',
        true,
        200,
        true,
        undefined,
        409,
        0,
      ],
    })
  } finally {
    await f.clean()
  }
})

test('activity promotion and sub-workstream acceptance recover readable children after interrupted parent writes and place them beside parent', async () => {
  const f = await fixture()
  try {
    const parent = await f.store.create(
      {
        title: 'Atlas pilot',
        activities: [
          ActivitySchema.parse({
            id: 'scope',
            title: 'Agree Atlas Partner Pilot Scope',
            participation: [{ day: '2025-03-15', title: 'Agree scope', state: 'ready' }],
          }),
        ],
        proposals: [
          {
            id: 'partner-plan',
            kind: 'subworkstream',
            title: 'Prepare Atlas Partner Launch Plan',
            outcome: 'Prepare the shared launch plan.',
            reason: 'Needs independent coordination.',
          },
        ],
      },
      NOW,
    )
    await f.send('/layout', { id: parent.id, x: 9000, y: -4000 }, 'PUT')

    // Promote activity with interrupted parent write, then retry + repeat
    interruptNextWrite(f.store, parent.id)
    const promoUrl = `/${parent.id}/activities/scope/promote`
    const interruptedPromo = await f.send(promoUrl, { revision: parent.revision })
    const promoChild = (await f.store.list()).find((item) => item.parentId === parent.id)!
    const renamedChild = await f.store.put({ ...promoChild, title: 'Refined scope' }, promoChild.revision)
    f.advance()
    const retryPromo = await f.send(promoUrl, { revision: parent.revision, title: 'Different title' })
    const promoResult = (await retryPromo.json()) as { parent: WorkstreamRecord; child: WorkstreamRecord }
    const repeatedPromo = await f.send(promoUrl, { revision: promoResult.parent.revision })

    // Accept sub-workstream proposal with interrupted parent write, then retry
    interruptNextWrite(f.store, parent.id)
    const acceptUrl = `/${parent.id}/proposals/partner-plan/accept`
    const interruptedAccept = await f.send(acceptUrl, { revision: promoResult.parent.revision })
    const retryAccept = await f.send(acceptUrl, { revision: promoResult.parent.revision })
    const acceptResult = (await retryAccept.json()) as { workstream: WorkstreamRecord; created: WorkstreamRecord }
    const report = await f.report()

    assert({
      given: 'interrupted parent updates during both activity promotion and sub-workstream proposal acceptance',
      should:
        'reuse readable children preserving edits and daily refs, place both beside parent, and never write layout into markdown',
      actual: [
        [interruptedPromo.status, retryPromo.status, repeatedPromo.status],
        promoChild.id,
        promoResult.child.id === promoChild.id && promoResult.child.title === 'Refined scope',
        promoResult.child.revision === renamedChild.revision,
        promoResult.parent.activities[0].participation.length,
        [interruptedAccept.status, retryAccept.status],
        acceptResult.workstream.proposals.length,
        report.layout[promoResult.child.id],
        report.layout[acceptResult.created.id],
        (await readFile(path.join(f.root, promoResult.child.path), 'utf8')).includes('position:'),
        (await f.store.list()).length,
      ],
      expected: [
        [503, 200, 200],
        '2025-03-15_07-08-09_Agree-Atlas-Partner-Pilot-Scope',
        true,
        true,
        1,
        [503, 200],
        0,
        { x: 9560, y: -4000 },
        { x: 9000, y: -3821 },
        false,
        3,
      ],
    })
  } finally {
    await f.clean()
  }
})

test('projects have no executable endpoints or scheduler state', async () => {
  const f = await fixture()
  try {
    const work = await f.store.create({ title: 'Atlas' }, '2025-03-15 12:00')
    const paths = [
      'run',
      'sky',
      'reporting/team/prepare',
      'reporting/team/delivery',
      'deliveries/reconcile',
      'deliveries/update/send',
      'activities/action/decision-policy',
    ]
    const responses = await Promise.all(paths.map((p) => f.send('/' + work.id + '/' + p, { revision: work.revision })))
    assert({
      given: 'old project actions on a valid project',
      should: 'leave the project untouched and advertise no scheduler',
      actual: [
        responses.map((r) => r.status),
        'automation' in (await f.report()),
        (await f.store.get(work.id))?.revision,
      ],
      expected: [paths.map(() => 404), false, work.revision],
    })
  } finally {
    await f.clean()
  }
})

test('relationship proposals and manual edits validate references, prerequisites, legacy ambiguity, and cycles', async () => {
  const f = await fixture()
  try {
    let target = await f.store.create(
      {
        title: 'Atlas scope',
        activities: [ActivitySchema.parse({ id: 'approve', title: 'Approve scope', kind: 'decision' })],
      },
      NOW,
    )
    const makeSource = (proposal: Partial<Workstream['proposals'][number]> = {}) =>
      f.store.create(
        {
          title: 'Atlas launch',
          activities: [
            ActivitySchema.parse({ id: 'launch', title: 'Start the pilot' }),
            ActivitySchema.parse({ id: 'prepare', title: 'Prepare support' }),
          ],
          proposals: [
            {
              id: 'link',
              kind: 'relation',
              title: 'Connect work',
              reason: 'Uses the agreed scope.',
              targetId: target.id,
              ...proposal,
            },
          ],
        },
        NOW,
      )

    // Non-blocking relation proposals: related, contributes, part-of
    const kindResults: unknown[] = []
    for (const kind of ['related', 'contributes', 'part-of'] as const) {
      const work = await makeSource({ relationKind: kind })
      const resp = await f.send(`/${work.id}/proposals/link/accept`, { revision: work.revision })
      const saved = (await f.store.get(work.id))!
      kindResults.push([
        resp.status,
        saved.parentId ?? null,
        saved.relations.map((r) => r.kind),
        saved.proposals.length,
      ])
    }

    // Legacy ambiguous reason without relationKind refused
    const legacyWork = await makeSource({ reason: 'prerequisite: Needs scope approval.' })
    const legacyResp = await f.send(`/${legacyWork.id}/proposals/link/accept`, { revision: legacyWork.revision })

    // Prerequisite proposal requires explicit review
    const prereqWork = await makeSource({ relationKind: 'prerequisite' })
    const incomplete = await f.send(`/${prereqWork.id}/proposals/link/accept`, { revision: prereqWork.revision })
    const relation = {
      kind: 'prerequisite',
      targetId: target.id,
      reason: 'Needs approved scope.',
      activityId: 'launch',
      requiredActivityId: 'approve',
      requiredResult: 'Small scope approved.',
    }
    const badAct = await f.send(`/${prereqWork.id}/proposals/link/accept`, {
      revision: prereqWork.revision,
      relation: { ...relation, requiredActivityId: 'missing' },
    })
    const accepted = await f.send(`/${prereqWork.id}/proposals/link/accept`, {
      revision: prereqWork.revision,
      relation,
    })
    const staleAccept = await f.send(`/${prereqWork.id}/proposals/link/accept`, {
      revision: prereqWork.revision,
      relation,
    })

    // Manual PUT validation: missing, self, blank result, cycles, dangling producer, contribution loops
    let b = await makeSource()
    const edit = (work: WorkstreamRecord, patch: unknown) =>
      f.send(`/${work.id}`, { revision: work.revision, patch }, 'PUT')
    const missing = await edit(b, { relations: [{ targetId: 'missing', kind: 'related', reason: '' }] })
    const self = await edit(b, { relations: [{ targetId: b.id, kind: 'related', reason: '' }] })
    const blank = await edit(b, {
      activities: [{ ...b.activities[0], requires: [{ workstreamId: target.id, activityId: 'approve', result: '' }] }],
    })
    const linked = await edit(b, {
      parentId: target.id,
      relations: [{ targetId: target.id, kind: 'contributes', reason: 'Supports pilot.' }],
      activities: [
        { ...b.activities[0], requires: [{ workstreamId: target.id, activityId: 'approve', result: 'Approved.' }] },
        b.activities[1],
      ],
    })
    b = (await f.store.get(b.id))!
    const parentCycle = await edit(target, { parentId: b.id })
    const resultCycle = await edit(target, {
      activities: [
        { ...target.activities[0], requires: [{ workstreamId: b.id, activityId: 'launch', result: 'Started.' }] },
      ],
    })
    const dangling = await edit(target, { activities: [] })
    const nonblocking = await edit(target, {
      relations: [{ targetId: b.id, kind: 'contributes', reason: 'Informs scope.' }],
    })
    target = (await f.store.get(target.id))!

    assert({
      given: 'relationship proposal acceptances and manual relationship/dependency edits',
      should:
        'persist reviewed directions, block ambiguous/invalid/cyclic/dangling changes, and permit non-blocking loops',
      actual: [
        kindResults,
        legacyResp.status,
        [incomplete.status, badAct.status, accepted.status, staleAccept.status],
        [
          missing.status,
          self.status,
          blank.status,
          linked.status,
          parentCycle.status,
          resultCycle.status,
          dangling.status,
          nonblocking.status,
        ],
      ],
      expected: [
        [
          [200, null, ['related'], 0],
          [200, null, ['contributes'], 0],
          [200, target.id, [], 0],
        ],
        400,
        [400, 400, 200, 409],
        [400, 400, 400, 200, 400, 400, 400, 200],
      ],
    })
  } finally {
    await f.clean()
  }
})
