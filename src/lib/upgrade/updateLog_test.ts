import * as path from 'node:path'
import { writeJson } from '#lib/jobs/files.ts'
import { assert, test } from '#test'
import { advance, fixture } from './fixtures.ts'
import type { UpgradePlan } from './plan.ts'
import { digest, type Installation } from './state.ts'
import { history, report } from './status.ts'
import { describeNext, describeUpdates, updateLog, type UpdateSummary } from './updateLog.ts'

const fail = async () => {
  throw new Error('The model is away')
}
const quiet = () => {}

const sharedSummary: UpdateSummary = {
  abilities: [{ title: 'Shared documents', detail: 'opens PDF and Word files' }],
}

/** Builds that each add one file to the one before. */
async function builds(install: Installation, base: string, count: number) {
  const list = [base]
  const files: Record<string, string> = {}
  for (let i = 1; i <= count; i++) {
    files[`src/part${i}.ts`] = `export const part = ${i}\n`
    list.push(await advance(install.code, files, `Build ${i}`, list.at(-1)))
  }
  return list
}

test('Each finished update is kept once with the builds it moved between and what it did to the notebook', async () => {
  await fixture(async ({ install, base }) => {
    const [, one, two] = await builds(install, base, 2)
    await report(install, 'updated', 'Updated Sky.', one, undefined, { from: base })
    const before = await updateLog(install)
    const data = {
      range: { target: two!, buildHead: one!, lastMigratedHead: base },
      assessment: {
        complete: true,
        summary: 'A folder and a field have new names.',
        changes: [{ kind: 'key', within: '', from: 'Done', to: 'Outcome', evidence: 'src/part2.ts' }],
        dependencies: [],
        compatibility: [],
        verification: [],
        decisions: [],
      },
      before: 'a',
      after: 'b',
      edits: [{}, {}],
    } as unknown as Omit<UpgradePlan, 'id'>
    const id = digest(JSON.stringify(data))
    await writeJson(path.join(install.state, 'plans', `${id}.json`), { id, ...data })
    await report(install, 'checking', 'Checking CI.', two, id)
    await report(install, 'updated', 'Verified Sky.', two, id)
    await updateLog(install)
    const after = await updateLog(install)
    assert({
      given: 'an app-only update, then one that also changed two notes, read three times',
      should: 'list each once, newest first, with its own builds, changed files and notebook changes',
      actual: [before.length, after.map(({ from, to, files, migration }) => [from, to, files, migration])],
      expected: [
        1,
        [
          [one, two, 1, { notes: 2, changes: [{ kind: 'key', from: 'Done', to: 'Outcome' }] }],
          [base, one, 2, 'off'],
        ],
      ],
    })
  })
})

test('An installation with an older history starts with its latest updates', async () => {
  await fixture(async ({ install, base }) => {
    const all = await builds(install, base, 13)
    for (const build of all) await report(install, 'updated', `Updated Sky to ${build.slice(0, 8)}.`, build)
    const log = await updateLog(install)
    assert({
      given: 'fourteen updates from before the replaced build was recorded',
      should: 'take the latest ten, each from the build the update before it installed',
      actual: [log.map((update) => update.to), log.map((update) => update.from)],
      expected: [all.slice(-10).reverse(), all.slice(-11, -1).reverse()],
    })
  })
})

test('A model that does not answer leaves the update in the list and is asked again later', async () => {
  await fixture(async ({ install, base }) => {
    const [, one, two] = await builds(install, base, 2)
    await report(install, 'updated', 'Updated Sky.', one, undefined, { from: base })
    await report(install, 'updated', 'Updated Sky.', two, undefined, { from: one })
    const errors: unknown[] = []
    const first = await describeNext(install, fail, (error) => errors.push(error))
    const [failed] = await updateLog(install)
    const asked: string[] = []
    const read = async (_code: string, from: string, to: string) => {
      asked.push(`${from}..${to}`)
      return sharedSummary
    }
    const second = await describeNext(install, read, quiet)
    const third = await describeNext(install, read, quiet)
    const log = await updateLog(install)
    assert({
      given: 'a failed description of the newest update, then a model that answers',
      should: 'move on to the older update, wait before asking about the newest again and keep both',
      actual: [
        [first, second, third],
        errors.length,
        failed!.failures,
        failed!.retryAt! - failed!.at >= 10 * 60_000,
        asked,
        log.map((update) => update.summary),
        (await history(install)).length,
      ],
      expected: [[true, true, false], 1, 1, true, [`${base}..${one}`], [undefined, sharedSummary], 2],
    })
    await writeJson(
      path.join(install.state, 'updates.json'),
      log.map((update) => (update.retryAt ? { ...update, retryAt: 1 } : update)),
    )
    await describeNext(install, read, quiet)
    const [recovered] = await updateLog(install)
    assert({
      given: 'the wait is over and the model answers',
      should: 'describe the newest update and forget the failure',
      actual: [recovered!.summary, recovered!.failures, recovered!.retryAt],
      expected: [sharedSummary, undefined, undefined],
    })
  })
})

test('An update the owner went back from is marked and never described', async () => {
  await fixture(async ({ install, base }) => {
    const [, one, two] = await builds(install, base, 2)
    await report(install, 'updated', 'Updated Sky.', one, undefined, { from: base })
    await updateLog(install)
    await report(install, 'restored', 'Restored Sky.', base)
    await report(install, 'updated', 'Updated Sky.', two, undefined, { from: base })
    const log = await updateLog(install)
    const asked: string[] = []
    const read = async (_code: string, _from: string, to: string) => {
      asked.push(to)
      return sharedSummary
    }
    while (await describeNext(install, read, quiet));
    assert({
      given: 'an update, a return to the build before it and a newer update from there',
      should: 'mark only the first as undone and describe only the newer one',
      actual: [log.map((update) => [update.to, update.from, !!update.undone]), asked],
      expected: [
        [
          [two, base, false],
          [one, base, true],
        ],
        [two],
      ],
    })
  })
})

test('Legacy news entries migrate gracefully to structured summaries while keeping old headlines on failure', async () => {
  await fixture(async ({ install, base }) => {
    const [, one] = await builds(install, base, 1)
    await report(install, 'updated', 'Updated Sky.', one, undefined, { from: base })
    await report(install, 'updated', 'Verified Sky.', one, undefined, { from: one })
    const file = path.join(install.state, 'updates.json')
    await writeJson(
      file,
      (await updateLog(install)).map((update) =>
        update.files ? { ...update, news: ['Old flat headline'] } : { ...update, news: [] },
      ),
    )
    const asked: string[] = []
    const read = (result: UpdateSummary | null) => async (_code: string, from: string, to: string) => {
      asked.push(`${from}..${to}`)
      return result
    }
    const errors: unknown[] = []
    // First attempt returns empty — legacy news stays intact and backoff engages.
    await describeNext(install, read({ abilities: [] }), (error) => errors.push(error))
    const duringFailure = await updateLog(install)
    const waits = await describeNext(install, read(sharedSummary), quiet)
    await writeJson(
      file,
      duringFailure.map((update) => ({ ...update, retryAt: undefined })),
    )
    while (await describeNext(install, read(sharedSummary), quiet));
    const migrated = await updateLog(install)
    assert({
      given: 'a legacy news-only update and a zero-file notebook check',
      should:
        'keep legacy headlines visible if migration fails, skip zero-file checks, and replace news once summary arrives',
      actual: [
        asked,
        errors.length,
        waits,
        duringFailure.map((u) => [u.news, u.summary]),
        migrated.map((u) => [u.news, u.summary]),
      ],
      expected: [
        [`${base}..${one}`, `${base}..${one}`],
        1,
        false,
        [
          [[], undefined],
          [['Old flat headline'], undefined],
        ],
        [
          [[], undefined],
          [undefined, sharedSummary],
        ],
      ],
    })
  })
})

test('Only an agent has its updates described, one at a time, while the service holds off the next update', async () => {
  await fixture(async ({ install, base }) => {
    const [, one, two] = await builds(install, base, 2)
    await report(install, 'updated', 'Updated Sky.', one, undefined, { from: base })
    await report(install, 'updated', 'Updated Sky.', two, undefined, { from: one })
    let held = 0
    const reads: Array<[string, number]> = []
    const start = (agent: boolean) => {
      const done = Promise.withResolvers<void>()
      const stop = describeUpdates(install, {
        wanted: () => agent,
        hold: () => {
          held++
          return () => {
            held--
            if (reads.length === 2) done.resolve()
          }
        },
        onError: done.reject,
        read: async (_code, _from, to) => {
          reads.push([to, held])
          return sharedSummary
        },
      })
      return { stop, done: done.promise }
    }
    start(false).stop()
    const owner = reads.length
    const agent = start(true)
    await agent.done
    agent.stop()
    assert({
      given: 'two finished updates on the owner’s own Sky, then on an agent',
      should: 'call no model for the owner, and for the agent read newest first with one hold at a time',
      actual: [owner, reads, held],
      expected: [
        0,
        [
          [two, 1],
          [one, 1],
        ],
        0,
      ],
    })
  })
})
