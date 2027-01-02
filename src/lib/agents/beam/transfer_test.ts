import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { assert, test } from '#test'
import { createAgentsHost } from '../host.ts'
import { bootCommand, stateDir, type MachineInfo } from '../runtime.ts'
import { pressRelations } from '../types.ts'
import { checkBoot } from './mod.ts'
import { present } from './snapshot.ts'
import { handoff, type Handoff } from './transfer.ts'

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'sky-beam-test-'))
  const roots = {
    DIR_BASE: join(dir, 'book'),
    DIR_USER_DATA: join(dir, 'data'),
    DIR_SKY_LOCAL: join(dir, 'agents', 'atlas'),
  }
  const beam = join(roots.DIR_SKY_LOCAL, 'beam')
  const state = stateDir(roots)
  const text = (disk = state) => readFile(join(disk, 'identity'), 'utf8')
  const create = async (value: string) => {
    await mkdir(state, { recursive: true })
    await writeFile(join(state, 'identity'), value)
  }
  await create('original')
  const events: string[] = []
  const runtime: Handoff = {
    stop: async () => {
      events.push('stop ' + (await text()))
    },
    transfer: async ({ original, previous }) => {
      const base = previous ? await text(previous) : 'fresh'
      await create(base)
      events.push('copy ' + (await text(original)) + ' to ' + base)
      return { snapshot: 'b'.repeat(64), home: 'c'.repeat(64) }
    },
    resume: async (running) => {
      events.push((running ? 'start ' : 'check stopped ') + (await text()))
    },
  }
  return {
    roots,
    beam,
    state,
    create,
    text,
    runtime,
    events,
    pending: join(beam, 'pending.json'),
    latest: join(beam, 'latest.json'),
    [Symbol.asyncDispose]: () => rm(dir, { recursive: true, force: true }),
  }
}

const failed = async (action: Promise<unknown>, part: string) =>
  action.then(
    () => false,
    (e: Error) => e.message.includes(part),
  )

test('Beam blocks ordinary lifecycle and permission changes while a maintenance disk occupies the VM slot', async () => {
  await using f = await fixture()
  const local = f.roots.DIR_SKY_LOCAL
  const host = createAgentsHost({ DIR_SKY_LOCAL: join(local, '../..'), agentRoots: () => f.roots })
  await writeJson(join(local, 'agent.json'), {
    ...pressRelations,
    name: 'Atlas',
    key: 'atlas',
    port: 12345,
    timezone: 'UTC',
  })
  const read = () => host.withAgent('atlas', async (r) => r.registration)
  const before = await read()
  await writeJson(f.pending, {})
  assert({
    given: 'an interrupted handoff even when the marker is malformed',
    should: 'let only the owner recovery path inspect the registration',
    actual: [
      await failed(read(), '--recover'),
      await host.withAgent('atlas', async (r) => r.registration, 'recoverBeam'),
    ],
    expected: [true, before],
  })
})

test('Beam never boots a copy with a different entry point or direct credentials', () => {
  const allowed = (extra: Partial<MachineInfo>) => {
    try {
      checkBoot({
        name: 'sky-agent',
        state: 'stopped',
        shared_folders: [],
        port_mappings: [],
        cmd: bootCommand,
        ...extra,
      })
      return true
    } catch {
      return false
    }
  }
  assert({
    given: 'the normal boot command, a maintenance boot, an override and a credential binding',
    should: 'require the ordinary boot command and the host broker',
    actual: [
      allowed({}),
      allowed({ cmd: ['/bin/sleep', 'infinity'] }),
      allowed({ entrypoint: ['custom'] }),
      allowed({ credentials: [{ name: 'example' }] }),
    ],
    expected: [true, false, false, false],
  })
})

test('Beam only publishes a new return disk after verification and preserves the power state', async () => {
  await using f = await fixture()
  const noDisk = await failed(handoff(f.roots, 'one', 'back'), 'no previous')
  const first = await (await handoff(f.roots, 'one', 'local')).run!(false, f.runtime)
  const mismatch = await failed(handoff(f.roots, 'two', 'back'), 'different agent')
  const second = await (await handoff(f.roots, 'one', 'back')).run!(true, f.runtime)
  assert({
    given: 'a stopped agent that later returns while running',
    should: 'carry the current files to the previous disk, retain both originals and reject a new registration',
    actual: [
      noDisk,
      mismatch,
      f.events,
      await f.text(join(f.beam, first.id, 'vm')),
      await f.text(join(f.beam, second.id, 'vm')),
      await f.text(),
      await present(f.pending),
    ],
    expected: [
      true,
      true,
      [
        'stop original',
        'copy original to fresh',
        'check stopped fresh',
        'stop fresh',
        'copy fresh to original',
        'start original',
      ],
      'original',
      'fresh',
      'original',
      false,
    ],
  })
})

test('Beam rolls back failed startup and leaves the previous return disk available', async () => {
  await using f = await fixture()
  const first = await (await handoff(f.roots, 'one', 'local')).run!(true, f.runtime)
  const back = await handoff(f.roots, 'one', 'back')
  f.events.length = 0
  const reverted = await failed(
    back.run!(true, {
      ...f.runtime,
      resume: async (running) => {
        if ((await f.text()) === 'original') throw new Error('Unhealthy')
        await f.runtime.resume(running)
      },
    }),
    'restored the original',
  )
  assert({
    given: 'a candidate that fails its health check',
    should: 'stop it before resuming the source and keep the last successful receipt',
    actual: [reverted, await f.text(), f.events, await readJson(f.latest), await present(f.pending)],
    expected: [true, 'fresh', ['stop fresh', 'copy fresh to original', 'stop original', 'start fresh'], first, false],
  })
})

test('Beam recovery is safe to repeat after shutdown or a failed stop', async () => {
  await using f = await fixture()
  const move = await handoff(f.roots, 'one', 'local')
  const interrupted = await failed(
    move.run!(true, {
      ...f.runtime,
      transfer: async () => {
        await f.create('partial')
        throw new Error('Copy failed')
      },
      stop: async () => {
        if ((await f.text()) === 'partial') throw new Error('Disk busy')
      },
    }),
    '--recover',
  )
  const blocked = await failed(handoff(f.roots, 'one', 'local'), '--recover')
  const recover = async () => (await handoff(f.roots, 'one', 'recover')).recover!
  const first = await failed(
    (await recover())({
      ...f.runtime,
      resume: async () => {
        throw new Error('Offline')
      },
    }),
    'Offline',
  )
  const original = await f.text()
  const result = await (await recover())(f.runtime)
  assert({
    given: 'an interrupted restore and a second interruption after renaming the original',
    should: 'retain the failed VM, block new moves and only re-open the original',
    actual: [
      interrupted,
      blocked,
      first,
      original,
      await f.text(join(f.beam, result.id, 'failed')),
      f.events,
      await present(f.pending),
    ],
    expected: [true, true, true, 'original', 'partial', ['stop partial', 'start original'], false],
  })
})

test('Beam rejects invalid transaction paths and foreign pending registrations', async () => {
  await using f = await fixture()
  const source = (await lstat(f.state)).ino
  await writeJson(f.pending, { id: '../other', registration: 'one', running: false, source })
  const invalid = await failed(handoff(f.roots, 'one', 'recover'), 'uuid')
  const id = randomUUID()
  await mkdir(join(f.beam, id))
  await writeJson(f.pending, { id, registration: 'two', running: false, source })
  const foreign = await failed((await handoff(f.roots, 'one', 'recover')).recover!(f.runtime), 'different agent')
  await writeJson(f.pending, { id, registration: 'one', running: false, source: source + 1 })
  const replaced = await failed(
    (await handoff(f.roots, 'one', 'recover')).recover!(f.runtime),
    'original VM folder changed',
  )
  await writeJson(f.pending, { id, registration: 'one', running: false, source })
  await rename(f.state, join(f.beam, id, 'vm'))
  await (
    await handoff(f.roots, 'one', 'recover')
  ).recover!(f.runtime)
  assert({
    given: 'invalid journals followed by a valid stopped-agent journal with no destination yet',
    should: 'only touch the registered original and keep it stopped',
    actual: [invalid, foreign, replaced, f.events, await f.text()],
    expected: [true, true, true, ['check stopped original'], 'original'],
  })
})
