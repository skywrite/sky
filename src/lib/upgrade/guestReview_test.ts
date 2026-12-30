import { spyOn } from 'bun:test'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as broker from '#lib/agents/broker/client.ts'
import { failure, ModelRejection } from '#lib/agents/inference/rejection.ts'
import * as guest from '#lib/agents/managedGuest.ts'
import { CodexUnavailable } from '#lib/agents/terminal/fallback.ts'
import * as coding from '#lib/coding/harness.ts'
import * as keys from '#shared/ai/keychainAuthFetch.ts'
import * as shared from '#shared/ai/sharedInference.ts'
import * as config from '#shared/config/loader.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { fixture, note } from './fixtures.ts'
import { createPlan } from './plan.ts'
import { reviewKey } from './review.ts'
import { clock, migrateInstalled, schedulerTools, tick, type SchedulerTools } from './schedule.ts'
import { checkpoint, setPolicy } from './state.ts'
import { notice, status, updateProblem } from './status.ts'

const report = { complete: true, summary: 'Verified the staging copy.' }
const page = 'notes/Atlas.md'

function guestSettings() {
  const managed = spyOn(guest, 'managedGuest').mockReturnValue(true)
  const settings = spyOn(config, 'readSkyConfigFile')
  const choose = (harness: 'codex' | 'pi', preset = 'default-gpt-6.3-astra') =>
    settings.mockReturnValue({
      text: '{}',
      parsed: {
        agent: { name: 'Atlas', role: 'Review proofs', harness },
        ai: {
          models: { strong: 'default-opus-5.6', fast: 'default-haiku', transcription: 'default-whisper' },
          taskAssignments: {
            'agent-codex': { kind: 'preset', value: preset },
            'migration-review': { kind: 'preset', value: 'default-haiku-5.5' },
          },
        },
      },
    })
  choose('codex')
  const access = spyOn(keys, 'hasKey').mockResolvedValue(false)
  const channel = spyOn(shared, 'modelsConnected').mockResolvedValue(false)
  const sharing = spyOn(shared, 'sharingModels').mockReturnValue(false)
  const harness = spyOn(coding, 'migrationHarness')
  const brokerCall = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: 'Reported.' })
  return {
    choose,
    managed,
    access,
    channel,
    sharing,
    harness,
    brokerCall,
    restore() {
      for (const spy of [brokerCall, harness, sharing, channel, access, settings, managed]) spy.mockRestore()
    },
  }
}

test('A managed migration selects its own harness and retries an outage on a clean copy', async () => {
  await fixture(
    async ({ install, base }) => {
      await note(install.notebook, page, 'Original')
      const range = { buildHead: base, lastMigratedHead: null, target: base }
      const f = guestSettings()
      const calls: string[] = []
      let interrupted = ''
      let problem: Error | undefined
      let clean = false
      try {
        f.harness.mockImplementation((name) => async ({ cwd, profile, resultPath }) => {
          calls.push(name + '/' + profile.model)
          if (name === 'codex' && problem) {
            interrupted = cwd
            await writeFile(join(cwd, 'book', page), 'Partial edit')
            await writeFile(resultPath, JSON.stringify({ ...report, summary: 'Unverified' }))
            throw problem
          }
          if (name === 'pi') {
            clean =
              cwd !== interrupted &&
              !existsSync(interrupted) &&
              !existsSync(resultPath) &&
              (await readFile(join(cwd, 'book', page), 'utf8')) === 'Original'
          }
          await writeFile(resultPath, JSON.stringify(report))
        })
        const key = await reviewKey(install)
        const preferred = await createPlan(install, range)
        const checks = f.access.mock.calls.length
        f.choose('codex', 'default-gpt-6.3-astra-xhigh')
        const changed = await reviewKey(install)
        f.choose('pi')
        const switched = await reviewKey(install)
        f.choose('codex')
        f.access.mockResolvedValue(true)
        problem = new CodexUnavailable('rate_limit', 'Unavailable')
        const fallback = await createPlan(install, range)
        assert({
          given: 'a valid Codex connection without a Pi key, then a rate limit after a partial edit',
          should: 'use each selected preset, discard partial output and identify the actual reviewer',
          actual: [
            preferred.inspector,
            checks,
            changed !== key,
            switched !== key,
            fallback.inspector,
            fallback.assessment.summary,
            fallback.edits,
            clean,
            calls,
            f.brokerCall.mock.calls.map(([input]) => input),
            await readFile(join(install.notebook, page), 'utf8'),
            await checkpoint(install),
          ],
          expected: [
            'codex',
            0,
            true,
            true,
            'pi',
            report.summary,
            [],
            true,
            ['codex/gpt-6.3-astra', 'codex/gpt-6.3-astra', 'pi/claude-haiku-5-5'],
            ['started', 'completed'].map((phase) => ({ op: 'harness.fallback', reason: 'rate_limit', phase })),
            'Original',
            null,
          ],
        })
        calls.length = 0
        const limit = new ModelRejection(failure('daily_requests', 'request', 429))
        problem = limit
        const denied = await createPlan(install, range).catch((error) => error)
        problem = undefined
        await createPlan(install, range)
        f.managed.mockReturnValue(false)
        await createPlan(install, range)
        assert({
          given: 'a shared policy denial, a new review and a headless installation outside a managed guest',
          should: 'keep the denial, prefer Codex again for the guest and leave the other installation on Pi',
          actual: [denied === limit, calls, f.brokerCall.mock.calls.length],
          expected: [true, ['codex/gpt-6.3-astra', 'codex/gpt-6.3-astra', 'pi/claude-haiku-5-5'], 2],
        })
      } finally {
        f.restore()
      }
    },
    undefined,
    { headless: true },
  )
})

test(
  'A boot before model sharing reconnects defers only migration and recovers without a key prompt',
  { timeout: 30000 },
  async () => {
    await fixture(
      async ({ install, base }) => {
        await note(install.notebook, page, 'Original')
        await setPolicy(install, { mode: 'autonomous', migrate: true })
        const f = guestSettings()
        let minute = 0
        let checks = 0
        const tools: SchedulerTools = {
          ...schedulerTools,
          time: {
            ...clock,
            now: () =>
              new ZonedDateTime({ date: '2030-01-02', time: '10:' + String(minute).padStart(2, '0'), timezone: 'UTC' }),
          },
          ci: async (_code, target, options) => {
            checks++
            return { target, gate: options!.gate!, status: 'passed', reason: 'Synthetic CI' }
          },
        }
        try {
          f.sharing.mockReturnValue(true)
          let during: unknown
          f.harness.mockImplementation(() => async ({ resultPath }) => {
            during = [await notice(install), await updateProblem(install)]
            await writeFile(resultPath, JSON.stringify({ ...report, decisions: ['Choose which draft to keep.'] }))
          })
          await migrateInstalled(install, tools)
          const initial = await status(install)
          for (minute = 1; minute <= 15; minute++) await tick(install, tools)
          const persistent = await status(install)
          assert({
            given: 'neither relay is listening despite a stale socket',
            should: 'defer without a warning, skip CI and inference, then identify a persistent connection problem',
            actual: [
              initial.event?.phase,
              initial.notice,
              persistent.notice?.failure,
              persistent.notice?.target,
              checks,
              f.harness.mock.calls.length,
              await checkpoint(install),
            ],
            expected: ['deferred', null, 'review-connection', base, 0, 0, null],
          })
          f.channel.mockImplementation(async (socket) => !!socket?.endsWith('/codex.sock'))
          await tick(install, tools)
          assert({
            given: 'only the selected Codex channel comes back',
            should: 'clear the stale notice before review and still surface an actual owner decision',
            actual: [during, f.harness.mock.calls, (await notice(install))?.message, await checkpoint(install)],
            expected: [[null, null], [['codex']], 'Choose which draft to keep.', null],
          })
          f.choose('pi')
          f.channel.mockResolvedValue(true)
          f.access.mockResolvedValue(true)
          minute++
          await tick(install, tools)
          assert({
            given: 'the owner switches harness while a cached plan is on hold',
            should: 'recheck using Pi without applying the old plan or dropping the decision',
            actual: [f.harness.mock.calls, (await notice(install))?.message, await checkpoint(install)],
            expected: [[['codex'], ['pi']], 'Choose which draft to keep.', null],
          })
        } finally {
          f.restore()
        }
      },
      undefined,
      { headless: true },
    )
  },
)
