import { spyOn } from 'bun:test'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as config from '#config'
import { writeJson } from '#lib/jobs/files.ts'
import { checkoutState } from '#lib/upgrade/discovery.ts'
import { advance, fixture, note, problem } from '#lib/upgrade/fixtures.ts'
import { pausePath } from '#lib/upgrade/gate.ts'
import { gitText } from '#lib/upgrade/git.ts'
import { switchBuild } from '#lib/upgrade/switch.ts'
import { assert, test } from '#test'
import { agentHeartbeatSetup } from '../heartbeat.ts'
import * as guests from '../managedGuest.ts'
import { operationalIssues, operationalMonitor, recordRepair } from './health.ts'
import { localService, localSky, retireLocalService, watchLocalSky } from './localSky.ts'
import { rescueGuest } from './rescue.ts'

const entry = 'src/commands/all/service/start.ts'
const files = { [entry]: 'export const build = "official"', '.gitignore': 'node_modules/\n' }

test('A local service fix leaves the updater a clean main and never follows a switch to a different build', async () => {
  await fixture(
    async ({ install, base, origin }) => {
      const guest = spyOn(guests, 'managedGuest').mockReturnValue(true)
      try {
        const dir = await localSky(install, 'prepare')
        await note(dir, entry, 'export const build = "local"')
        await note(dir, 'src/test.ts', 'export const example = true')
        const missing = await problem(localSky(install, 'activate'))
        await mkdir(join(dir, 'src/node_modules'))
        await localSky(install, 'activate')
        const pending = await localSky(install, 'status')
        const local = await localService(install)
        const stop = await watchLocalSky(install, join(dir, 'src'), () => {})
        stop?.()
        const running = await localSky(install, 'status')
        const clean = await checkoutState(install.code)
        const target = await advance(origin, { ...files, [entry]: 'export const build = "updated"' }, 'Update', base)
        await gitText(install.code, 'fetch', 'origin', 'main')
        await switchBuild(install.code, base, target)
        assert({
          given: 'a tested local fix, a new file and an upstream change to the same source',
          should: 'keep the old edits, run the official update and require fresh activation for a new base',
          actual: [
            missing.includes('frozen dependencies'),
            pending.includes('next idle reload'),
            running.includes('Running local service'),
            local,
            clean.blocked,
            await localService(install),
            await readFile(join(install.code, entry), 'utf8'),
            await readFile(join(dir, entry), 'utf8'),
            await readFile(join(dir, 'src/test.ts'), 'utf8'),
            (await localSky(install, 'prepare')) !== dir,
          ],
          expected: [
            true,
            true,
            true,
            join(dir, entry),
            [],
            undefined,
            'export const build = "updated"',
            'export const build = "local"',
            'export const example = true',
            true,
          ],
        })
      } finally {
        guest.mockRestore()
      }
    },
    files,
    { headless: true },
  )
})

test('Only managed guests can activate local Sky, with an official fallback for a failed boot and update tests', async () => {
  await fixture(
    async ({ install }) => {
      const guest = spyOn(guests, 'managedGuest').mockReturnValue(false)
      try {
        const refused = await problem(localSky(install, 'prepare'))
        guest.mockReturnValue(true)
        const dir = await localSky(install, 'prepare')
        await mkdir(join(dir, 'src/node_modules'))
        await localSky(install, 'activate')
        guest.mockReturnValue(false)
        const unavailable = await localService(install)
        guest.mockReturnValue(true)
        const first = await localService(install)
        const afterCrash = await localService(install)
        await localSky(install, 'activate')
        const next = await localService(install)
        const stop = await watchLocalSky(install, join(dir, 'src'), () => {})
        stop?.()
        const afterSuccess = await localService(install)
        await localSky(install, 'deactivate')
        let reload = false
        const cancel = await watchLocalSky(install, join(dir, 'src'), () => {
          reload = true
        })
        cancel?.()
        const afterUndo = await localService(install)
        await localSky(install, 'activate')
        await writeJson(pausePath(install.root), { test: true })
        assert({
          given: 'a personal installation, an interrupted startup, a confirmed startup, deactivation and an upgrade',
          should: 'only select the local service when authorized and healthy or explicitly reactivated',
          actual: [
            refused.includes('managed agent VM'),
            unavailable,
            first,
            afterCrash,
            next,
            afterSuccess,
            reload,
            afterUndo,
            await localService(install),
          ],
          expected: [
            true,
            undefined,
            join(dir, entry),
            undefined,
            join(dir, entry),
            join(dir, entry),
            true,
            undefined,
            undefined,
          ],
        })
      } finally {
        guest.mockRestore()
      }
    },
    files,
    { headless: true },
  )
})

test('A checked host rollback preserves private edits and cannot certify its own recovery', async () => {
  await fixture(
    async ({ install }) => {
      const guest = spyOn(guests, 'managedGuest').mockReturnValue(true)
      try {
        const root = join(install.home, '.sky')
        const local = {
          ...config,
          DIR_SKY_LOCAL: root,
          DIR_CODE: install.code,
          DIR_BASE: install.notebook,
          HEADLESS: true,
          DIR_AUTOMATIONS: join(install.notebook, 'automations'),
          DIR_USER_DATA: join(install.home, 'data'),
          DIR_STATE: join(install.home, 'data/state'),
        }
        await agentHeartbeatSetup(local, () => ({ name: 'Atlas', role: 'Review samples' }))()
        const dir = await localSky(install, 'prepare')
        await note(dir, entry, 'export const build = "draft"')
        await mkdir(join(dir, 'src/node_modules'))
        await localSky(install, 'activate')
        await localService(install)
        const stop = await watchLocalSky(install, join(dir, 'src'), () => {})
        stop?.()
        const monitor = operationalMonitor(root)
        for (let attempt = 0; attempt < 3; attempt++) await monitor.heartbeat('heartbeat', true)
        const [issue] = await operationalIssues(root)
        await recordRepair(root, issue!, { phase: 'failed', at: 1 })
        const probe = await rescueGuest(local, install, issue!.id, 'inspect')
        const act = () => rescueGuest(local, install, issue!.id, 'official', probe?.version)
        const applied = await act()
        const repeated = await act()
        const [waiting] = await operationalIssues(root)
        assert({
          given: 'the failed private build and a duplicate host response',
          should: 'deselect that build exactly once, retain its changes and require a fresh retry',
          actual: [
            probe?.localService,
            !!applied,
            repeated,
            await localService(install),
            await readFile(join(dir, entry), 'utf8'),
            waiting?.repair?.phase,
          ],
          expected: [true, true, null, undefined, 'export const build = "draft"', 'verifying'],
        })
      } finally {
        guest.mockRestore()
      }
    },
    files,
    { headless: true },
  )
})

test('A local service can stall after confirming its boot', async () => {
  await fixture(
    async ({ install }) => {
      const guest = spyOn(guests, 'managedGuest').mockReturnValue(true)
      try {
        const dir = await localSky(install, 'prepare')
        await mkdir(join(dir, 'src/node_modules'))
        await localSky(install, 'activate')
        await localService(install)
        const stop = await watchLocalSky(install, join(dir, 'src'), () => {})
        stop?.()
        const other = await retireLocalService(install, process.pid + 1)
        const unrelated = await localSky(install, 'status')
        const retired = await retireLocalService(install, process.pid)
        const next = await localService(install)
        await localSky(install, 'activate')
        const replaced = await retireLocalService(install, process.pid)
        assert({
          given: 'a late watchdog result, the failed process and a subsequent activation',
          should: 'fall back to the official service only for that process and preserve the edited copy',
          actual: [
            other,
            unrelated.includes('Running local service'),
            retired,
            next,
            replaced,
            await localService(install),
          ],
          expected: [undefined, true, true, undefined, undefined, join(dir, entry)],
        })
      } finally {
        guest.mockRestore()
      }
    },
    files,
    { headless: true },
  )
})
