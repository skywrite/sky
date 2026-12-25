import { resolveCapture } from '#lib/workstreams/capture.ts'
import { assert, test } from '#test'
import { matches, members } from './catalog.ts'
import { first, second, third, fixture, handbook, meeting } from './fixture.ts'
import { interviewContext, purposeSearch, type Judge } from './purpose.ts'
import { CollectionStore } from './store.ts'
import { blank, type Filter } from './types.ts'

const purpose = 'Find evidence for the Atlas trail pilot. Leave out unrelated meetings.'
const signal = new AbortController().signal

test('a project interview consults selected material and keeps historic sources independent', async () => {
  const env = await fixture()
  try {
    const store = new CollectionStore(env.owner)
    const child = await store.save({ ...blank, name: 'Trail guides', description: '', include: [handbook, second] })
    const request = {
      intent: 'Start the Atlas pilot.',
      answers: [],
      documents: { include: [first], children: [child.id], exclude: [second] },
    }
    const context = await interviewContext(store, request)
    const sources = context.sources
    assert({
      given: 'a meeting, a child collection, and an excluded meeting',
      should: 'include the attached transcript and child text first and withhold the exclusion even from the model',
      actual: [
        sources[0]?.path,
        sources[0]?.content.includes('trail signs'),
        sources.some((s) => s.path === handbook && s.selected),
        sources.some((s) => s.path === second),
      ],
      expected: [first, true, true, false],
    })
    await env.owner.put(third, meeting('Trail pilot'))
    const next = await interviewContext(store, request)
    const hit = next.sources.find((s) => s.path === third)!
    const proposal = {
      title: 'Atlas',
      outcome: null,
      understanding: 'Pilot',
      horizon: null,
      horizonEvidence: null,
      situationKnown: false,
      sourceIds: [hit.id],
      question: null,
      goals: ['Test the maps'],
      purpose,
    }
    const decide = (quote: string) =>
      resolveCapture(request, { ...proposal, evidence: [{ id: hit.id, quote, reason: 'Pilot testing' }] }, next)
    assert({
      given: 'untrusted model output',
      should: 'only accept new documents with a real quote from the offered revision',
      actual: [
        decide('Fiction').sources.some((s) => s.path === third),
        decide('Test offline maps').sources.find((s) => s.path === third)?.revision,
        (await store.read()).collections.length,
      ],
      expected: [false, hit.revision, 1],
    })
  } finally {
    await env.close()
  }
})
test('purpose matching preserves explicit exclusions, refreshes changed documents and does not modify shared parents', async () => {
  const env = await fixture()
  try {
    const store = new CollectionStore(env.owner)
    const batches: string[][] = []
    const judge: Judge = async (_purpose, docs) => {
      batches.push(docs.map((d) => d.title))
      return {
        matches: docs.map((d, index) => ({
          index,
          quote: d.content.includes('Test offline maps') ? 'Test offline maps' : 'fictional phrase',
          reason: 'Pilot feedback',
        })),
      }
    }
    const search = purposeSearch(store, judge)
    const filter: Filter = { ...blank, purpose, exclude: [second] }
    const { id } = await store.ensureProject(
      'atlas',
      'Atlas',
      { purpose, include: [], exclude: [second] },
      'Atlas-Pilot',
    )
    const current = async () => (await store.read()).collections.find((row) => row.id === id)!
    const refresh = async (active = true) => search.refresh(await current(), signal, async () => active)
    await refresh(false)
    assert({ given: 'a closed project', should: 'skip automatic checks', actual: batches.length, expected: 0 })
    await refresh()
    await refresh()
    const initial = await current()
    assert({
      given: 'the same private collection refreshed twice',
      should: 'keep only verified matches and cache rejections',
      actual: [batches.length, initial.findings?.map((row) => row.id), initial.exclude, initial.projectId],
      expected: [1, [first], [second], 'atlas'],
    })
    await env.owner.put(first, '---\nsummary: Atlas update\n---\nUnrelated news.')
    await env.owner.put(
      third,
      '---\nsummary: New guide\nrel:\n  - ref: projects/Atlas-Pilot\n    reason: Published map\n---\nNo keyword here.',
    )
    const all = await store.catalog()
    const before = await members(all, initial, [])
    assert({
      given: 'a changed version and a direct project link with no body match',
      should: 'stop using stale evidence and include the new link',
      actual: [
        before.map((s) => s.item.id),
        (await matches(all, initial, '', 12)).rows.find((s) => s.id === third)?.reason?.includes('Published map'),
      ],
      expected: [[third], true],
    })
    await refresh()
    assert({
      given: 'a new revision that no longer supports the old claim',
      should: 'only reconsider changed candidates',
      actual: [batches.at(-1)?.length, (await current()).findings],
      expected: [1, []],
    })
    const parent = await store.save({ ...blank, children: [id], name: 'Fieldwork', description: '' })
    const reviewed = { ids: [parent.id], mode: 'live' as const, recordings: false }
    const call = async (route: string, data: unknown) => {
      const response = await env.app.request('http://localhost/collections/_api/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      if (!response.ok) throw new Error(await response.text())
      return response.json()
    }
    const recipient = { agent: 'eleanor' }
    const review = await call('review', { ...reviewed, who: recipient })
    await call('share', { ...reviewed, recipient, revision: review.revision })
    const count = batches.length
    await env.owner.put(first, meeting('A new trail'))
    await refresh()
    assert({
      given: 'a purpose collection included by a shared parent',
      should: 'defer changes until access is reviewed',
      actual: [batches.length, (await current()).findings],
      expected: [count, []],
    })
    const manual = await search.discover(filter, signal)
    assert({
      given: 'a requested preview',
      should: 'show new material without mutating the shared definition',
      actual: [manual.findings.length, (await current()).findings],
      expected: [1, []],
    })
  } finally {
    await env.close()
  }
})
test('copy a file to Library and use it before creating any project', async () => {
  const env = await fixture()
  try {
    const upload = async (origin: string, file = new File(['# Trial\nUse the coastal route.'], 'Atlas.md')) => {
      const body = new FormData()
      body.set('file', file)
      return env.app.request('http://localhost/collections/_api/project/file', {
        method: 'POST',
        headers: { origin },
        body,
      })
    }
    const denied = await upload('https://example.com')
    const result = await upload('http://localhost')
    if (!result.ok) throw new Error(await result.text())
    const { id } = await result.json()
    const store = new CollectionStore(env.owner)
    const context = await interviewContext(store, {
      intent: 'Prepare Atlas',
      answers: [],
      documents: { include: [id], exclude: [] },
    })
    assert({
      given: 'a local document attached on the first screen',
      should: 'limit imports to the owner and make its text available before starting work',
      actual: [
        denied.status,
        id.startsWith('library/'),
        context.sources[0]?.content.includes('coastal route'),
        (await env.projects.list()).length,
        (await store.read()).collections.length,
      ],
      expected: [403, true, true, 0, 0],
    })
    const spreadsheet = await upload('http://localhost', new File(['site,total\nSeaside,17'], 'Atlas.csv'))
    if (!spreadsheet.ok) throw new Error(await spreadsheet.text())
    const sheet = (await spreadsheet.json()).id
    const consult = async (include: string[], searchFiles: boolean) =>
      (
        await interviewContext(store, {
          intent: 'Seaside',
          answers: [],
          documents: { include, exclude: [], searchFiles },
        })
      ).sources.some((s) => s.path === sheet && s.content.includes('Seaside'))
    assert({
      given: 'an attached spreadsheet and a note with the same name',
      should: 'keep both and search other files only with permission',
      actual: [
        sheet !== id,
        await consult([sheet], false),
        await consult([], false),
        await consult([], true),
        await consult([], false),
      ],
      expected: [true, true, false, true, false],
    })
  } finally {
    await env.close()
  }
})
test('new documents still qualify when higher ranked historical matches fill the initial review', async () => {
  const env = await fixture()
  try {
    for (let i = 0; i < 51; i++)
      await env.owner.put('library/Route-' + i + '.md', '---\ntitle: Waypoint ' + i + '\n---\n\nWaypoint marker')
    const store = new CollectionStore(env.owner)
    const batches: number[] = []
    const search = purposeSearch(store, async (_purpose, docs) => {
      batches.push(docs.length)
      return {
        matches: docs.flatMap((d, index) =>
          d.content.includes('new sign') ? [{ index, reason: 'Updated marker', quote: 'new sign' }] : [],
        ),
      }
    })
    const { id } = await store.ensureProject('atlas', 'Atlas', { include: [], exclude: [], purpose: 'waypoint' })
    const current = async () => (await store.read()).collections.find((c) => c.id === id)!
    const run = async () => search.refresh(await current(), signal, async () => true)
    for (let i = 0; i < 5; i++) await run()
    await env.owner.put('library/Updates.md', '---\ntitle: Update\n---\n\nWaypoint has a new sign')
    await run()
    const row = await current()
    const manual = await search.discover(row, signal)
    assert({
      given: 'a capped first scan, a lower-ranked arrival and an explicit check',
      should: 'review the new document automatically and continue into the older backlog on demand',
      actual: [batches, row.findings?.map((r) => r.id), manual.examined, manual.candidates],
      expected: [[12, 12, 12, 12, 1, 3], ['library/Updates.md'], 52, 52],
    })
  } finally {
    await env.close()
  }
})
