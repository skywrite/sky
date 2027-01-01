import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { writeJson } from '#lib/jobs/files.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { assert, test } from '#test'
import { build, prepare } from './build.ts'
import { manualRollback } from './engine.ts'
import { advance, fixture, note, problem, type Fixture } from './fixtures.ts'
import { closeGate, paused, pausePath } from './gate.ts'
import { gitText } from './git.ts'
import { guestBinary, stageBun } from './guestBun.ts'
import { rehearse } from './plan.ts'
import { prepareRescue, rescueFile } from './safety.ts'
import { schedulerTools, tick, type SchedulerTools } from './schedule.ts'
import { snapshot } from './snapshot.ts'
import { checkpoint, digest, recordCheckpoint, setPolicy } from './state.ts'
import { status } from './status.ts'
import { applySnapshot } from './transaction.ts'

const pin = '9.2.1'
const old = '9.2.0'
const previous = { '.bun-version': old, 'src/hello.ts': 'export {}' }
const fake = (version: string) => `#!/bin/sh
case "$1" in
  --version) echo ${version} ;;
  --no-env-file) test "$2" = install && test "$3" = --frozen-lockfile && mkdir node_modules ;;
  *) exit 1 ;;
esac
`
const versionOf = (file: string) => execFileSync(file, ['--version'], { encoding: 'utf8' }).trim()

function release(version: string, corrupt = false) {
  return async (url: string, file: string) => {
    const name = 'bun-linux-aarch64'
    const zip = zipSync({ [name + '/bun']: strToU8(fake(version)) })
    const root = 'https://github.com/oven-sh/bun/releases/download/bun-v' + pin + '/'
    if (url === root + 'SHASUMS256.txt') await writeFile(file, digest(zip) + '  ' + name + '.zip\n')
    else if (url === root + name + '.zip') await writeFile(file, corrupt ? 'broken' : zip)
    else throw new Error('Unexpected download.')
  }
}

async function guest({ install, origin, base }: Fixture) {
  const active = guestBinary(install.home)
  await mkdir(dirname(active), { recursive: true })
  await writeFile(active, fake(old), { mode: 0o755 })
  await note(install.code, '.git/info/exclude', 'node_modules/\n')
  await recordCheckpoint(install, base)
  await setPolicy(install, { mode: 'autonomous', migrate: false })
  const target = await advance(origin, { '.bun-version': pin, 'src/hello.ts': 'export {}' }, 'Change Bun', base)
  const runs: string[] = []
  const tools: SchedulerTools = {
    ...schedulerTools,
    ci: async (_code, sha, options) => ({
      status: 'passed',
      reason: 'Passed.',
      gate: options?.gate ?? 'personal-ready',
      target: sha,
    }),
    builds: {
      prepare: async (candidate, signal) => {
        candidate.managed = true
        candidate.bun = active
        await prepare(candidate, signal, (home, required, _arch, binary, abort) =>
          stageBun(home, required, 'arm64', binary, abort, release(pin)),
        )
      },
      smoke: async (candidate) => {
        runs.push(
          [candidate.code === install.code ? 'live' : 'copy', versionOf(candidate.bun), versionOf(active)].join(' '),
        )
      },
      probe: async () => {
        throw new Error('App-only updates must leave the notebook alone.')
      },
    },
  }
  return { active, runs, target, tools }
}

test('A managed guest rehearses and switches Bun with Sky, then rolls both back', { timeout: 30000 }, async () => {
  await fixture(
    async (input) => {
      const { install, base } = input
      const { active, runs, target, tools } = await guest(input)
      await tick(install, tools)
      assert({
        given: 'an automatic build with a different Bun pin',
        should: 'use the new runtime for both installs before publishing it and leave the notebook checkpoint alone',
        actual: [
          runs,
          await gitText(install.code, 'rev-parse', 'HEAD'),
          versionOf(active),
          await checkpoint(install),
          (await status(install)).event?.phase,
        ],
        expected: [[`copy ${pin} ${old}`, `live ${pin} ${pin}`], target, pin, base, 'updated'],
      })
      await manualRollback(install, true)
      assert({
        given: 'rollback of a successful guest upgrade',
        should: 'restore the matching runtime and build',
        actual: [versionOf(active), await gitText(install.code, 'rev-parse', 'HEAD'), paused(install.root)],
        expected: [old, base, false],
      })
    },
    previous,
    { headless: true },
  )
})

test('A failed live startup restores the previous guest runtime automatically', { timeout: 30000 }, async () => {
  await fixture(
    async (input) => {
      const { install, base } = input
      const { active, tools } = await guest(input)
      tools.builds.smoke = async (candidate) => {
        if (candidate.code === install.code && versionOf(active) === pin) throw new Error('Failed live check')
      }
      const error = await problem(tick(install, tools))
      assert({
        given: 'the new build fails after the runtime rename',
        should: 'restore the old runtime and checkout before reopening the service',
        actual: [
          error.includes('Failed live check'),
          versionOf(active),
          await gitText(install.code, 'rev-parse', 'HEAD'),
          paused(install.root),
        ],
        expected: [true, old, base, false],
      })
    },
    previous,
    { headless: true },
  )
})

test(
  'Independent recovery restores Bun after interruption between rename and verification',
  { timeout: 30000 },
  async () => {
    await fixture(
      async (input) => {
        const { install, base } = input
        const { active, target, tools } = await guest(input)
        await gitText(install.code, 'fetch', 'origin')
        await prepareRescue(install.root)
        await rehearse(
          install,
          { range: { buildHead: base, lastMigratedHead: base, target } },
          async (verified) => {
            const pause = await closeGate(install.root)
            const record = await snapshot(install, verified)
            await problem(
              applySnapshot(install, record, pause, async () => {
                throw new Error('Interrupted')
              }),
            )
            const switched = versionOf(active)
            await writeJson(pausePath(install.root), { ...pause, owner: 2147483647 })
            const rescue = await runExecutable(
              process.execPath,
              ['--no-env-file', rescueFile(install.root), '--service'],
              {
                env: { HOME: install.home },
              },
            )
            assert({
              given: 'the updater exited with the new binary in place',
              should: 'boot the original runtime and checkout through the independent recovery bundle',
              actual: [
                switched,
                rescue.success,
                versionOf(active),
                await gitText(install.code, 'rev-parse', 'HEAD'),
                paused(install.root),
              ],
              expected: [pin, true, old, base, false],
            })
          },
          undefined,
          tools.builds,
        )
      },
      previous,
      { headless: true },
    )
  },
)

test('Bun downloads require an exact pin, a verified archive and the correct executable', async () => {
  await fixture(async ({ install }) => {
    const active = join(install.home, 'bun')
    await writeFile(active, fake(old))
    await chmod(active, 0o755)
    const stage = (dir: string, required: string, binary: string, corrupt = false) =>
      stageBun(join(install.home, dir), required, 'arm64', active, undefined, release(binary, corrupt))
    const personal = build(install, install.code, install.home, install.notebook)
    await note(install.code, '.bun-version', pin)
    assert({
      given: 'a malformed pin, a damaged archive, a wrong version and an ordinary installation',
      should: 'reject each before changing the installed version',
      actual: [
        (await problem(stage('bad', '../latest', pin))).includes('exact stable'),
        (await problem(stage('corrupt', pin, pin, true))).includes('checksum'),
        (await problem(stage('wrong', pin, old))).includes('requested version'),
        (await problem(prepare(personal))).includes('Install that version'),
        await readFile(active, 'utf8'),
      ],
      expected: [true, true, true, true, fake(old)],
    })
  })
})
