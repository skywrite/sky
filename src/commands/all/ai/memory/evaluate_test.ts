import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import { BufferedOutput } from '#commands/lib/output/BufferedOutput.ts'
import * as config from '#config'
import { assert, test } from '#test'
import MemoryEvaluateTask from './evaluate.ts'

type Args = Parameters<MemoryEvaluateTask['run']>[0]['args']

async function run(root: string, overrides: Partial<Args>) {
  const context = CommandContext.test({
    ...config,
    DIR_TIME: path.join(root, 'time'),
    DIR_STATE_AI_CHATS: path.join(root, 'chats'),
    DIR_AI_MEMORY: root,
  })
  const result = await new MemoryEvaluateTask().run({
    args: {
      list: false,
      cases: undefined,
      history: false,
      from: undefined,
      through: undefined,
      limit: undefined,
      details: false,
      json: false,
      profile: undefined,
      inputRate: undefined,
      outputRate: undefined,
      execute: false,
      ...overrides,
    },
    context,
    tasks: new CommandService(context),
    rawArgs: { _: [] },
  })
  return { result, logs: (context.output as BufferedOutput).getLogs() }
}

test('ai:memory:evaluate - selected offline comparisons and preview use no live memory or provider', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-memory-command-'))
  try {
    await writeFile(path.join(root, 'private.md'), '---\nkind: preference\n---\nEntirely unrelated guidance.')
    const list = await run(root, { list: true, cases: 'merge,scope' })
    const replay = await run(root, { cases: 'scope', json: true })
    const preview = await run(root, {
      cases: 'resume',
      profile: 'default-haiku-5.5',
      inputRate: 1,
      outputRate: 2,
      json: true,
    })
    const report = JSON.parse(replay.logs[0])
    const estimate = JSON.parse(preview.logs[0])
    assert({
      given: 'a selected replay and a priced preview with an empty keychain',
      should: 'return self-contained JSON and avoid sending requests or touching the configured store',
      actual: [
        list.result.ok,
        list.logs[0].split('\n').length,
        report.cases.map((item: { id: string }) => item.id),
        report.safetyPassed,
        replay.logs[0].includes('Entirely unrelated'),
        estimate.preview.calls,
        estimate.modelReview,
        await readdir(root),
      ],
      expected: [true, 2, ['scope'], true, false, 3, undefined, ['private.md']],
    })
    const history = await run(root, { history: true, from: '2031-03-01', through: '2031-03-02', json: true })
    assert({
      given: 'an empty local history',
      should: 'report no saved chats',
      actual: JSON.parse(history.logs[0]).chats,
      expected: 0,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ai:memory:evaluate - reject ambiguous or unsafe mode combinations', async () => {
  const invalid: Partial<Args>[] = [
    { history: true, profile: 'mock', execute: true, from: '2031-03-01', through: '2031-03-02' },
    { history: true },
    { from: '2031-03-01' },
    { limit: 100 },
    { cases: 'missing' },
    { cases: 'scope,scope' },
    { list: true, execute: true },
    { execute: true },
    { profile: 'mock', inputRate: 1 },
  ]
  const results = await Promise.all(invalid.map((args) => run('unavailable', args)))
  assert({
    given: 'incomplete or incompatible options including history with model replay',
    should: 'reject each request without emitting a report',
    actual: results.every(({ result, logs }) => result.failed && result.message && !logs.length),
    expected: true,
  })
})
