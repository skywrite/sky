import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { bootFirmwareCheck, type FirmwareTools } from './bootstrap.ts'
import { advance, fixture, note, source } from './fixtures.ts'
import { gitText } from './git.ts'
import { scan } from './notebook.ts'
import { parsedRecord } from './probe.ts'
import { bootstrapFile, prepareBootstrap } from './safety.ts'
import { clock, schedulerTools, tick, type SchedulerTools } from './schedule.ts'
import { checkpoint, recordCheckpoint, setPolicy } from './state.ts'
import { status } from './status.ts'

const at = (time: string, date = '2030-01-02') => new ZonedDateTime({ time, date, timezone: 'UTC' })

test(
  'The firmware bootstrapper bundles outside the checkout with zero AI or markdown dependencies',
  { timeout: 30000 },
  async () => {
    await fixture(async ({ install }) => {
      await prepareBootstrap(install.root)
      const file = bootstrapFile(install.root)
      const info = await stat(file)
      const bundle = await readFile(file, 'utf8')
      assert({
        given: 'prepareBootstrap bundles bootstrap.ts into the private upgrade directory',
        should: 'produce a self-contained bundle free of Pi, AI SDK, and MarkdownStore code',
        actual: [
          info.size > 0,
          bundle.includes('pi-coding-agent'),
          bundle.includes('MarkdownStore'),
          bundle.includes('migrationPrompt'),
        ],
        expected: [true, false, false, false],
      })
    })
  },
)

test(
  'Stage 1 always installs new CI-green code before Stage 2 migrates, so a broken migrator never bricks updates',
  { timeout: 30000 },
  async () => {
    await fixture(
      async ({ install, base, origin }) => {
        const { code, notebook } = install
        await recordCheckpoint(install, base)
        await note(notebook, 'streaks/Atlas.md', '# Sample\n')
        await writeFile(path.join(code, '.git/info/exclude'), 'node_modules/\n')
        await note(code, 'src/node_modules/previous', 'old')
        const first = await advance(origin, source('habits'), 'Broken migrator release', base)
        await setPolicy(install, { mode: 'autonomous', migrate: true })
        let minute = 0
        const observedHeadsDuringMigrate: string[] = []
        const tools: SchedulerTools = {
          ...schedulerTools,
          time: { ...clock, now: () => at(`10:0${minute}`) },
          ci: async (_c, sha, options) => ({
            status: 'passed',
            gate: options?.gate ?? 'autonomous-ready',
            target: sha,
            reason: 'Passed',
          }),
          builds: {
            prepare: async ({ code: candidate }) => {
              await mkdir(path.join(candidate, 'node_modules'))
              await mkdir(path.join(candidate, 'src/node_modules'))
            },
            smoke: async () => {},
            probe: async ({ notebook: dir }) =>
              Promise.all(
                (await scan(dir)).map(async ({ name }) => ({
                  name,
                  indexed: true,
                  typed: true,
                  problems: 0,
                  relationships: [],
                  parsed: parsedRecord(Document.fromMarkdown(await readFile(path.join(dir, name), 'utf8'))),
                })),
              ),
          },
          migrator: async (ws) => {
            const liveHead = await gitText(code, 'rev-parse', 'HEAD')
            observedHeadsDuringMigrate.push(liveHead)
            if (liveHead === first) {
              // Simulate a broken migrator on the first release returning incomplete.
              await writeFile(ws.resultPath, JSON.stringify({ complete: false, summary: 'Broken on first release.' }))
              return
            }
            // On the second release, the fixed migrator succeeds.
            await mkdir(path.join(ws.book, 'habits'), { recursive: true })
            const text = await readFile(path.join(ws.book, 'streaks/Atlas.md'), 'utf8')
            await writeFile(path.join(ws.book, 'habits/Atlas.md'), text)
            await import('node:fs/promises').then((fs) => fs.unlink(path.join(ws.book, 'streaks/Atlas.md')))
            await writeFile(
              ws.resultPath,
              JSON.stringify({
                complete: true,
                summary: 'Migrated streaks to habits.',
                changes: [{ kind: 'move', within: '', from: 'streaks', to: 'habits', evidence: 'src/records.ts' }],
                dependencies: [],
                compatibility: [],
                verification: ['Verified move'],
                decisions: [],
              }),
            )
          },
        }

        // Tick 1: Stage 1 flashes `first`, then Stage 2 runs on `first` and blocks with IncompleteReview.
        await tick(install, tools)
        const afterFirst = await status(install)
        const headAfterFirst = await gitText(code, 'rev-parse', 'HEAD')
        const cpAfterFirst = await checkpoint(install)

        // Push a second commit that fixes the migrator.
        const second = await advance(
          origin,
          { ...source('habits'), 'src/fix.ts': 'export const ok = true\n' },
          'Fix migrator',
          first,
        )
        minute++
        await tick(install, tools)
        const afterSecond = await status(install)

        assert({
          given: 'a first release whose migration blocks, followed by a second release that fixes it',
          should:
            'install the first build before running its migrator, stay unblocked on the next push, and migrate using the second build',
          actual: {
            observedHeadsDuringMigrate,
            firstPhase: afterFirst.event?.phase,
            headAfterFirst,
            cpAfterFirst,
            secondPhase: afterSecond.event?.phase,
            headAfterSecond: await gitText(code, 'rev-parse', 'HEAD'),
            cpAfterSecond: await checkpoint(install),
            migratedFile: await readFile(path.join(notebook, 'habits/Atlas.md'), 'utf8'),
          },
          expected: {
            observedHeadsDuringMigrate: [first, second],
            firstPhase: 'blocked',
            headAfterFirst: first,
            cpAfterFirst: base,
            secondPhase: 'updated',
            headAfterSecond: second,
            cpAfterSecond: second,
            migratedFile: '# Sample\n',
          },
        })
      },
      source('streaks'),
      { headless: true },
    )
  },
)

test(
  'Pre-boot firmware check flashes CI-green code without touching the notebook and rate-limits to once per minute',
  { timeout: 30000 },
  async () => {
    await fixture(
      async ({ install, base, origin }) => {
        const { code, notebook } = install
        await recordCheckpoint(install, base)
        await note(notebook, 'streaks/Atlas.md', '# Sample\n')
        await writeFile(path.join(code, '.git/info/exclude'), 'node_modules/\n')
        await note(code, 'src/node_modules/previous', 'old')
        const target = await advance(origin, source('habits'), 'Firmware fix', base)
        await setPolicy(install, { mode: 'autonomous', migrate: true })
        let now = at('12:00').epochMilliseconds
        let remoteCalls = 0
        const tools: FirmwareTools = {
          ci: async (_c, sha, options) => ({
            status: 'passed',
            gate: options?.gate ?? 'autonomous-ready',
            target: sha,
            reason: 'Passed',
          }),
          builds: {
            prepare: async ({ code: candidate }) => {
              await mkdir(path.join(candidate, 'node_modules'))
              await mkdir(path.join(candidate, 'src/node_modules'))
            },
            smoke: async () => {},
          },
          remote: async (...args) => {
            remoteCalls++
            return schedulerTools.remote(...args)
          },
          check: schedulerTools.check,
          nowMs: () => now,
        }
        const firstRun = await bootFirmwareCheck(install, tools)
        const sameMinute = await bootFirmwareCheck(install, tools)
        now += 60_000
        const nextMinute = await bootFirmwareCheck(install, tools)
        assert({
          given:
            'a pre-boot autonomous check with a CI-green commit, followed by a same-minute restart and next-minute restart',
          should:
            'flash code immediately without touching the notebook, skip same-minute polls, and stay current afterward',
          actual: [
            firstRun,
            sameMinute,
            nextMinute,
            remoteCalls,
            await gitText(code, 'rev-parse', 'HEAD'),
            await checkpoint(install),
            await readFile(path.join(notebook, 'streaks/Atlas.md'), 'utf8'),
          ],
          expected: [true, false, false, 2, target, base, '# Sample\n'],
        })
      },
      source('streaks'),
      { headless: true },
    )
  },
)
