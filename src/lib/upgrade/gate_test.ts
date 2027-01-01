import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import process from 'node:process'
import { appActivity } from '#lib/agents/appActivity.ts'
import { writeJson } from '#lib/jobs/files.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { exists } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { fixture, problem } from './fixtures.ts'
import { closeGate, openGate, participants, participate, paused, pausePath } from './gate.ts'
import { prepareRescue, rescueFile } from './safety.ts'
import { ensurePrivateState } from './state.ts'
import { reclaim } from './workspace.ts'

// A crashed VM counts its processes from 1 again, so what it left behind names a process that runs again.
const leftover = { pid: process.pid, boot: randomUUID() }

test('work left over from before a crash does not hold up an update, even when its process number is in use again', async () => {
  await fixture(async ({ install: { root } }) => {
    await writeJson(path.join(root, 'active', 'service.json'), { ...leftover, kind: 'service-work', supervised: true })
    const leave = await participate(root, 'service-work')
    const during = await participants(root)
    const busy = await problem(closeGate(root, true))
    leave()
    const pause = await closeGate(root, true)
    assert({
      given: 'an assignment cut off by a crash and one that is running',
      should: 'wait for the running one only',
      actual: [during.length, busy, pause.owner, await participants(root)],
      expected: [1, 'Error: Waiting for active Sky assignments to finish.', process.pid, []],
    })
  })
})

test('an update cut off by a crash lets the service start, even when its process number is in use again', async () => {
  await fixture(async ({ install: { root, home } }) => {
    await prepareRescue(root)
    const { pid: owner, boot } = leftover
    await writeJson(pausePath(root), { id: randomUUID(), owner, boot, service: true, test: null })
    const start = await runExecutable(process.execPath, ['--no-env-file', rescueFile(root), '--service'], {
      env: { HOME: home },
      timeout: 10_000,
    })
    assert({
      given: 'a pause from before the crash, with no change to undo',
      should: 'end the pause and let the service start',
      actual: [start.success, start.stderr, paused(root)],
      expected: [true, '', false],
    })
  })
})

test('a rehearsal cut off by a crash is cleaned up, even when its process number is in use again', async () => {
  await fixture(async ({ install }) => {
    await ensurePrivateState(install)
    const scratch = path.join(install.state, 'rehearsal-Example')
    await writeJson(path.join(scratch, 'rehearsal.json'), { ...leftover, scratch })
    await reclaim(install)
    assert({
      given: 'a private rehearsal from before the crash',
      should: 'remove it',
      actual: await exists(scratch),
      expected: false,
    })
  })
})

test('App admission is scoped to one installation and serialized with closing its update gate', async () => {
  await fixture(async ({ install: { root } }) => {
    const other = path.join(root, 'other')
    const apps = appActivity(() => {}, 60000, root)
    try {
      await apps.viewing('proofs', 'Proofs')
      await apps.viewing('proofs', 'Proofs')
      const first = await participants(root)
      const busy = await problem(closeGate(root, true))
      const independent = await closeGate(other, true)
      await openGate(other, independent)
      apps.close()
      const pause = await closeGate(root, true)
      const late = appActivity(() => {}, 60000, root)
      try {
        const refused = await problem(late.viewing('proofs', 'Proofs'))
        assert({
          given: 'two viewers of the same app and another agent with no active apps',
          should: 'share one hold, defer only this agent and never admit a viewer during the actual switch',
          actual: [
            first.map((p) => p.kind),
            busy,
            paused(other),
            refused.includes('Sky is upgrading'),
            late.active('proofs'),
          ],
          expected: [['app'], 'Error: Update ready. Waiting until you finish using Proofs.', false, true, false],
        })
      } finally {
        late.close()
        await openGate(root, pause)
      }
    } finally {
      apps.close()
    }
  })
})
