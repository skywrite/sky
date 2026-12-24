import { spyOn } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { forward } from '#lib/agents/inference/policy.ts'
import * as guest from '#lib/agents/managedGuest.ts'
import * as keys from '#shared/ai/keychainAuthFetch.ts'
import * as models from '#shared/ai/models.ts'
import * as shared from '#shared/ai/sharedInference.ts'
import * as config from '#shared/config/loader.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { piCall } from '#test/pi.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { discover, pinned } from './discovery.ts'
import { advance, fixture, note, problem, source } from './fixtures.ts'
import { gitText } from './git.ts'
import { scan } from './notebook.ts'
import { createPlan, readPlan } from './plan.ts'
import { parsedRecord } from './probe.ts'
import { clock, schedulerTools, tick, type SchedulerTools } from './schedule.ts'
import { checkpoint, recordCheckpoint, setPolicy } from './state.ts'
import { status } from './status.ts'
import { updateLog } from './updateLog.ts'

const finding = { complete: true, summary: 'Pi traced the records reader.', readers: ['src/records.ts'], concerns: [] }
const decision = {
  complete: true,
  summary: 'Move the old folder.',
  changes: [{ kind: 'move', within: '', from: 'streaks', to: 'habits', evidence: 'src/records.ts' }],
  dependencies: [],
  compatibility: [],
  decisions: [],
  verification: ['Check the records.'],
}

// Exercise the real updater, Pi SDK and structured Sky decision. Substitute the VM identity and the two providers.
function reviewers() {
  const vm = spyOn(guest, 'managedGuest').mockReturnValue(true)
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue({ text: '{}', parsed: {} })
  const sharing = spyOn(shared, 'sharingModels').mockReturnValue(true)
  const calls: string[] = []
  const replies: [string, unknown][] = []
  const relay = spyOn(shared, 'modelTransport').mockReturnValue((async (endpoint, init) => {
    const request = new Request(endpoint, init)
    const data = Buffer.from(await request.arrayBuffer()).toString('base64')
    return forward(
      { id: 1, url: request.url, data, type: request.headers.get('content-type') ?? '', beta: '' },
      request.signal,
      async () => true,
      (async (_url, options) => {
        const payload = String(options?.body)
        calls.push(payload)
        const [tool, input] = replies.shift() ?? ['finish_inspection', finding]
        return piCall('toolu_' + calls.length, tool, input, JSON.parse(payload).model)
      }) as typeof fetch,
      async () => 'test-only',
    )
  }) as typeof fetch)
  const prompts: string[] = []
  const assignments: string[] = []
  const sky = spyOn(models, 'aiModelForTask').mockImplementation((id) => {
    if (id !== 'migration-review') throw new Error('Unexpected model assignment')
    assignments.push(models.taskProfile(id))
    return {
      model: new MockLanguageModelV4({
        doGenerate: async ({ prompt }) => {
          const text = JSON.stringify(prompt)
          prompts.push(text)
          return {
            content: [{ type: 'text', text: JSON.stringify(text.includes('Source part') ? finding : decision) }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
            warnings: [],
          }
        },
      }),
    }
  })
  return {
    vm,
    settings,
    calls,
    assignments,
    replies,
    prompts,
    restore() {
      for (const spy of [sky, relay, sharing, settings, vm]) spy.mockRestore()
    },
  }
}

const oldName = 'streaks/Atlas.md'
const newName = 'habits/Atlas.md'
const privateText = 'Private journal text.\n'

// Avoid a literal storage pattern that would identify this reader even without Pi.
const records = (name: string) => ({
  'src/records.ts': `const collection = '${name}'\nexport const read = () => load(collection)\n`,
})

test(
  'Automatic VM upgrades delegate the skipped source range to Pi before Sky rehearses and publishes',
  { timeout: 30000 },
  async () => {
    await fixture(
      async ({ install, base, origin }) => {
        const { notebook, code } = install
        await recordCheckpoint(install, base)
        await note(notebook, oldName, privateText)
        await writeFile(join(code, '.git/info/exclude'), 'node_modules/\n')
        await note(code, 'src/node_modules/previous', 'old')
        const middle = await advance(origin, records('intermediate'), 'Intermediate release', base)
        const r = reviewers()
        try {
          let minute = 0
          let green = true
          const probes: string[][] = []
          const tools: SchedulerTools = {
            ...schedulerTools,
            time: {
              ...clock,
              now: () => new ZonedDateTime({ date: '2030-01-02', time: '10:0' + minute, timezone: 'UTC' }),
            },
            ci: async (_code, target, options) => ({
              gate: options!.gate!,
              target,
              status: green ? 'passed' : 'pending',
              reason: 'Synthetic CI',
            }),
            builds: {
              prepare: async ({ code }) => {
                await mkdir(join(code, 'node_modules'))
                await mkdir(join(code, 'src/node_modules'))
              },
              smoke: async () => {},
              probe: async ({ notebook }) => {
                const files = await scan(notebook)
                probes.push(files.map(({ name }) => name))
                return Promise.all(
                  files.map(async ({ name }) => ({
                    name,
                    indexed: true,
                    typed: true,
                    problems: 0,
                    relationships: [],
                    parsed: parsedRecord(Document.fromMarkdown(await readFile(join(notebook, name), 'utf8'))),
                  })),
                )
              },
            },
          }
          await setPolicy(install, { mode: 'autonomous', migrate: false })
          await tick(install, tools)
          const target = await advance(origin, records('habits'), 'Current release', middle)
          await setPolicy(install, { mode: 'autonomous', migrate: true })
          green = false
          minute++
          await tick(install, tools)
          assert({
            given: 'one app-only upgrade followed by an unverified target',
            should: 'leave the old notebook checkpoint intact and invoke neither model',
            actual: [
              await gitText(code, 'rev-parse', 'HEAD'),
              await checkpoint(install),
              r.calls.length,
              r.prompts.length,
            ],
            expected: [middle, base, 0, 0],
          })
          green = true
          minute++
          await tick(install, tools)
          minute++
          await tick(install, tools)
          assert({
            given: 'Pi reported a finding before reading the assigned evidence',
            should: 'hold the upgrade without paying to repeat it on the next poll',
            actual: [(await status(install)).event?.phase, r.calls.length, r.prompts.length, await checkpoint(install)],
            expected: ['blocked', 1, 0, base],
          })
          r.settings.mockReturnValue({
            text: '{}',
            parsed: {
              ai: {
                models: { strong: 'default-opus-5.6', fast: 'default-haiku', transcription: 'default-whisper' },
                taskAssignments: { 'agent-coding': { kind: 'preset', value: 'default-haiku-5.5' } },
              },
            },
          })
          r.calls.length = 0
          r.replies.push(
            ['read_source', { path: '' }],
            ['read_source', { path: 'src/records.ts' }],
            ['finish_inspection', { ...finding, readers: [] }],
          )
          minute++
          await tick(install, tools)
          const event = (await status(install)).event
          if (!event?.plan) throw new Error(event?.message ?? 'Expected an automatic migration plan.')
          const plan = await readPlan(install, event.plan)
          const sent = r.calls.join('\n')
          const final = r.prompts[0]
          // Anthropic reserves a non-callable placeholder for changes to the tool list.
          const toolsSeen = JSON.parse(r.calls[0])
            .tools.map((tool: { name: string }) => tool.name)
            .filter((name: string) => name !== '__pi_deferred_placeholder__')
            .sort()
          const evidence = [
            base,
            middle,
            target,
            'Intermediate release',
            'Current release',
            'Original src/records.ts',
            'Candidate src/records.ts',
          ]
          assert({
            given: 'a changed coding preset and a notebook one release behind the installed app',
            should: 'let Pi investigate both trees and give only Sky the local counts',
            actual: {
              calls: r.calls.length,
              toolsSeen,
              missing: evidence.filter((value) => !sent.includes(value)),
              privateData: /Atlas|Private journal text|sky-terminal-/.test(sent + final),
              counts: [sent.includes('possibleStorageRenames'), final.includes('possibleStorageRenames')],
              decisions: r.prompts.length,
              usedFinding: final.includes(finding.summary),
            },
            expected: {
              calls: 3,
              toolsSeen: ['finish_inspection', 'read_source'],
              missing: [],
              privateData: false,
              counts: [false, true],
              decisions: 1,
              usedFinding: true,
            },
          })
          const [updated, skipped] = await updateLog(install)
          assert({
            given: 'a move identified through the reader Pi requested',
            should: 'verify the copy, publish, check the live result and record which update used Pi',
            actual: {
              phase: event.phase,
              range: plan.range,
              commits: plan.commits,
              inspected: plan.inspected,
              probes,
              text: await readFile(join(notebook, newName), 'utf8'),
              checkpoint: await checkpoint(install),
              migrations: [skipped.migration, updated.migration],
            },
            expected: {
              phase: 'updated',
              range: { buildHead: middle, lastMigratedHead: base, target },
              commits: 2,
              inspected: ['src/records.ts'],
              probes: [[oldName], [newName], [newName]],
              text: privateText,
              checkpoint: target,
              migrations: [
                'off',
                { inspector: 'pi', notes: 1, changes: [{ kind: 'move', from: 'streaks', to: 'habits' }] },
              ],
            },
          })
        } finally {
          r.restore()
        }
      },
      records('streaks'),
      { headless: true },
    )
  },
)

test(
  'A guest cannot reuse a personal inspection, skip reading evidence or read arbitrary files',
  { timeout: 20000 },
  async () => {
    await fixture(
      async ({ install, origin, base }) => {
        await recordCheckpoint(install, base)
        await advance(origin, source('habits'), 'Updated reader', base)
        await note(install.notebook, oldName, privateText)
        const range = pinned(await discover(install))
        const r = reviewers()
        try {
          r.vm.mockReturnValue(false)
          const local = await createPlan(install, range)
          assert({
            given: 'an ordinary installation with a headless setting',
            should: 'review directly without Pi',
            actual: [local.inspector, r.calls.length, r.prompts.length],
            expected: [undefined, 0, 2],
          })
          r.vm.mockReturnValue(true)
          const unobserved = await problem(createPlan(install, range))
          r.replies.push(['read_source', { path: '' }], ['read_source', { path: '../book/' + oldName }])
          const invalid = await problem(createPlan(install, range))
          r.replies.push(['read_source', { path: '' }], ['finish_inspection', { ...finding, complete: false }])
          const incomplete = await problem(createPlan(install, range))
          assert({
            given: 'a premature finish, a failed source read and an incomplete report',
            should: 'never fall back to Sky, decide on partial evidence or change the checkpoint',
            actual: [
              unobserved.includes('Pi did not verify'),
              invalid.includes('Pi did not verify'),
              incomplete.includes('incomplete'),
              r.calls.join('').includes('Private journal text'),
              r.prompts.length,
              await checkpoint(install),
            ],
            expected: [true, true, true, false, 2, base],
          })
        } finally {
          r.restore()
        }
      },
      undefined,
      { headless: true },
    )
  },
)

test('Migration review resolves both model assignments on each plan and resumes completed Pi pages', async () => {
  await fixture(async ({ install, base, origin }) => {
    await recordCheckpoint(install, base)
    await advance(origin, source('habits'), 'Updated reader', base)
    await note(install.notebook, oldName, privateText)
    const range = pinned(await discover(install))
    const r = reviewers()
    const access = spyOn(keys, 'hasKey').mockImplementation(async (_store, secret) => secret.category === 'anthropic')
    try {
      const preset = (value: string) => ({ kind: 'preset' as const, value })
      const assign = (coding: string, sky: string) =>
        r.settings.mockReturnValue({
          text: '{}',
          parsed: {
            ai: {
              models: { strong: 'default-opus-5.6', fast: 'default-haiku', transcription: 'default-whisper' },
              taskAssignments: { 'agent-coding': preset(coding), 'migration-review': preset(sky) },
            },
          },
        })
      const reasoning = models.roleProfile('reasoning')
      assign('default-gpt-6.1-sol', reasoning)
      const blocked = await problem(createPlan(install, range))
      assert({
        given: 'the decision model has a connection but Pi’s selected model does not',
        should: 'name the missing provider and spend no inference requests',
        actual: [blocked.includes('OpenAI'), r.calls.length, r.prompts.length],
        expected: [true, 0, 0],
      })
      access.mockResolvedValue(true)
      assign('default-haiku-5.5', 'default-gpt-6.1-sol')
      r.replies.push(['read_source', { path: '' }])
      await createPlan(install, range)
      await createPlan(install, range)
      r.settings.mockReturnValue({ text: '{}', parsed: {} })
      r.replies.push(['read_source', { path: '' }])
      await createPlan(install, range)
      const original = models.getProfile(reasoning).model
      assert({
        given: 'separate presets, a repeated plan and a reset to the reasoning role',
        should: 'reuse only the matching Pi finding and ask Sky for a fresh decision every time',
        actual: [r.calls.map((request) => JSON.parse(request).model), r.assignments, await checkpoint(install)],
        expected: [
          ['claude-haiku-5-5', 'claude-haiku-5-5', original, original],
          ['default-gpt-6.1-sol', 'default-gpt-6.1-sol', reasoning],
          base,
        ],
      })
    } finally {
      access.mockRestore()
      r.restore()
    }
  })
})
