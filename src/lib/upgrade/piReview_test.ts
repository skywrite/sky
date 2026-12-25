import { spyOn } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { forward } from '#lib/agents/inference/policy.ts'
import * as keys from '#shared/ai/keychainAuthFetch.ts'
import * as models from '#shared/ai/models.ts'
import * as shared from '#shared/ai/sharedInference.ts'
import * as config from '#shared/config/loader.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { piCall, piText } from '#test/pi.ts'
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

const decision = {
  complete: true,
  summary: 'Moved streaks to habits.',
  changes: [{ kind: 'move', within: '', from: 'streaks', to: 'habits', evidence: 'src/records.ts' }],
  dependencies: [],
  compatibility: [],
  decisions: [],
  verification: ['Checked git log and moved streaks/Atlas.md to habits/Atlas.md.'],
}

// Exercise the real updater and real Pi SDK with full native tools (bash, write, edit, read, grep, find, ls).
function piHarness() {
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue({ text: '{}', parsed: {} })
  const sharing = spyOn(shared, 'sharingModels').mockReturnValue(true)
  const calls: string[] = []
  const replies: Array<['tool', string, unknown] | ['text', string]> = []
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
        const model = JSON.parse(payload).model
        const next = replies.shift() ?? ['text', 'Finished without report.']
        return next[0] === 'tool' ? piCall('toolu_' + calls.length, next[1], next[2], model) : piText(next[1], model)
      }) as typeof fetch,
      async () => 'test-only',
    )
  }) as typeof fetch)
  return {
    settings,
    calls,
    replies,
    restore() {
      for (const spy of [relay, sharing, settings]) spy.mockRestore()
    },
  }
}

const oldName = 'streaks/Atlas.md'
const newName = 'habits/Atlas.md'
const privateText = 'Private journal text.\n'

const records = (name: string) => ({
  'src/records.ts': `const collection = '${name}'\nexport const read = () => load(collection)\n`,
})

test(
  'Automatic upgrades delegate end-to-end migration to Pi with full native coding tools',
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
        const r = piHarness()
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
            should: 'leave the old notebook checkpoint intact and invoke no model',
            actual: [await gitText(code, 'rev-parse', 'HEAD'), await checkpoint(install), r.calls.length],
            expected: [middle, base, 0],
          })
          green = true
          minute++
          await tick(install, tools)
          minute++
          await tick(install, tools)
          assert({
            given: 'Pi finished without writing result.json',
            should: 'keep the new code installed while holding notebook migration without paying to repeat it',
            actual: [
              (await status(install)).event?.phase,
              r.calls.length,
              await gitText(code, 'rev-parse', 'HEAD'),
              await checkpoint(install),
            ],
            expected: ['blocked', 1, target, base],
          })
          // Changing Migration review preset invalidates the hold and selects the new model.
          r.settings.mockReturnValue({
            text: '{}',
            parsed: {
              ai: {
                models: { strong: 'default-opus-5.6', fast: 'default-haiku', transcription: 'default-whisper' },
                taskAssignments: { 'migration-review': { kind: 'preset', value: 'default-haiku-5.5' } },
              },
            },
          })
          r.calls.length = 0
          r.replies.push(
            [
              'tool',
              'bash',
              {
                command:
                  'git -C candidate log --oneline -n 3 && mkdir -p book/habits && mv book/streaks/Atlas.md book/habits/Atlas.md',
              },
            ],
            ['tool', 'write', { path: 'result.json', content: JSON.stringify(decision) }],
            ['text', 'Migration complete.'],
          )
          minute++
          await tick(install, tools)
          const event = (await status(install)).event
          if (!event?.plan) throw new Error(event?.message ?? 'Expected an automatic migration plan.')
          const plan = await readPlan(install, event.plan)
          const toolsSeen = JSON.parse(r.calls[0])
            .tools.map((tool: { name: string }) => tool.name)
            .filter((name: string) => name !== '__pi_deferred_placeholder__')
            .sort()
          const secondCall = r.calls[1] ?? ''
          assert({
            given: 'a changed migration-review preset and a notebook one release behind the installed app',
            should: 'give Pi full native coding tools to inspect git history, migrate book/, and write result.json',
            actual: {
              calls: r.calls.length,
              model: JSON.parse(r.calls[0]).model,
              toolsSeen,
              sawCommits: secondCall.includes('Intermediate release') && secondCall.includes('Current release'),
            },
            expected: {
              calls: 3,
              model: 'claude-haiku-5-5',
              toolsSeen: ['bash', 'edit', 'find', 'grep', 'ls', 'read', 'write'],
              sawCommits: true,
            },
          })
          const [updated, skipped] = await updateLog(install)
          assert({
            given: 'a notebook migrated directly by Pi in the staging copy',
            should: 'verify with probes, publish atomically, advance checkpoint, and record inspector pi',
            actual: {
              phase: event.phase,
              range: plan.range,
              commits: plan.commits,
              probes,
              text: await readFile(join(notebook, newName), 'utf8'),
              checkpoint: await checkpoint(install),
              migrations: [skipped.migration, updated.migration],
            },
            expected: {
              phase: 'updated',
              range: { buildHead: target, lastMigratedHead: base, target },
              commits: 2,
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

test('Migration review checks provider access and follows Settings → AI → Models → By Task → Migration review', async () => {
  await fixture(async ({ install, base, origin }) => {
    await recordCheckpoint(install, base)
    await advance(origin, source('habits'), 'Updated reader', base)
    await note(install.notebook, oldName, privateText)
    const range = pinned(await discover(install))
    const r = piHarness()
    const access = spyOn(keys, 'hasKey').mockImplementation(async (_store, secret) => secret.category === 'anthropic')
    try {
      const assign = (preset?: string) =>
        r.settings.mockReturnValue({
          text: '{}',
          parsed: preset
            ? {
                ai: {
                  models: { strong: 'default-opus-5.6', fast: 'default-haiku', transcription: 'default-whisper' },
                  taskAssignments: { 'migration-review': { kind: 'preset', value: preset } },
                },
              }
            : {},
        })
      assign('default-gpt-6.1-sol')
      const blocked = await problem(createPlan(install, range))
      assert({
        given: 'migration-review is pinned to an unconnected provider',
        should: 'name the missing provider and spend no inference requests',
        actual: [blocked.includes('OpenAI'), r.calls.length],
        expected: [true, 0],
      })
      assign('default-haiku-5.5')
      r.replies.push(
        ['tool', 'write', { path: 'result.json', content: JSON.stringify({ ...decision, changes: [] }) }],
        ['text', 'No changes needed.'],
      )
      await createPlan(install, range)
      assign(undefined)
      r.replies.push(
        ['tool', 'write', { path: 'result.json', content: JSON.stringify({ ...decision, changes: [] }) }],
        ['text', 'No changes needed.'],
      )
      await createPlan(install, range)
      const defaultModel = models.getProfile(models.roleProfile('reasoning')).model
      assert({
        given: 'pinning migration-review to a preset and resetting to the default role',
        should: 'affect the next run and restore the reasoning role on reset',
        actual: [JSON.parse(r.calls[0]).model, JSON.parse(r.calls[2]).model, await checkpoint(install)],
        expected: ['claude-haiku-5-5', defaultModel, base],
      })
    } finally {
      access.mockRestore()
      r.restore()
    }
  })
})
