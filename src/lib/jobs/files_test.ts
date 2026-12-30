import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { DIR_BASE, DIR_SKY_LOCAL, DIR_STATE, DIR_USER_DATA } from '#config'
import { assert, test } from '#test'
import { atomicWrite, FileError, localLockPath, shouldSyncWrites, withLock, withProcessLock } from './files.ts'

test('Process locks follow the installation while the records stay portable', async () => {
  const keys = [path.join(DIR_BASE, 'time', 'write.lock'), path.join(DIR_STATE, 'write.lock')]
  const locks = await Promise.all(keys.map(localLockPath))
  const local = path.join(DIR_SKY_LOCAL, 'upgrades', 'admission')
  const adjacent = path.join(DIR_USER_DATA + '-archive', 'write.lock')
  assert({
    given: 'two portable records with the same lock name and explicit local and unrelated paths',
    should: 'map each portable key to a distinct, stable local path and keep other paths unchanged',
    actual: [
      locks.every((lock) => path.dirname(lock) === path.join(DIR_SKY_LOCAL, 'locks')),
      new Set(locks).size,
      await Promise.all(keys.map(localLockPath)),
      await Promise.all(locks.map(localLockPath)),
      await localLockPath(local),
      await localLockPath(adjacent),
    ],
    expected: [true, 2, locks, locks, local, adjacent],
  })
})

test('atomicWrite with explicit sync durability writes atomically, sets 0600 permissions, and removes temp files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-files-atomic-test-'))
  const file = path.join(dir, 'record.json')
  try {
    await atomicWrite(file, '{"v":1}\n', { sync: true })
    await atomicWrite(file, '{"v":2}\n', { sync: true })
    const info = await stat(file)
    assert({
      given: 'an explicit durable atomicWrite replacement',
      should: 'honor sync overrides, preserve 0600 permissions, replace atomically, and leave no temp files',
      actual: [
        shouldSyncWrites(true),
        shouldSyncWrites(false),
        await readFile(file, 'utf8'),
        info.mode & 0o777,
        await readdir(dir),
      ],
      expected: [true, false, '{"v":2}\n', 0o600, ['record.json']],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('overlapping retries of a dead lock owner preserve the new owner lock', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-files-lock-test-'))
  const file = path.join(dir, 'scan.lock')
  try {
    await symlink('2147483647:synthetic-dead-owner', file)
    let producers = 0
    let settled = 0
    let release!: () => void
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = Promise.allSettled(
      Array.from({ length: 8 }, () =>
        withLock(
          file,
          async () => {
            producers++
            await hold
          },
          false,
        ).finally(() => {
          settled++
        }),
      ),
    )
    for (let attempt = 0; settled < 7 && producers <= 1 && attempt < 100; attempt++) await delay(10)
    release()
    const attempts = await pending
    assert({
      given: 'several clients discover the same dead lock owner',
      should: 'start one producer and refuse duplicates without deleting its lock',
      actual: [
        producers,
        attempts.filter(
          (result) =>
            result.status === 'rejected' && result.reason instanceof FileError && result.reason.status === 409,
        ).length,
      ],
      expected: [1, 7],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a lock from an earlier boot is free, even when its process number is in use again', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-files-boot-test-'))
  const [scan, job, held] = ['scan.lock', 'job.lock', 'held.lock'].map((name) => path.join(dir, name))
  const before = `${process.pid}:${randomUUID()}-${randomUUID()}`
  try {
    await mkdir(job)
    await symlink(before, scan)
    await symlink(before, path.join(job, 'owner'))
    await symlink(`${process.pid}:${randomUUID()}`, held)
    const take = async () => 'taken'
    assert({
      given: 'two locks from before a crash and one held now, all with the number of a running process',
      should: 'take over the first two and respect the third',
      actual: [
        await withLock(scan, take, false),
        await withProcessLock(job, take),
        await withLock(held, take, false).catch((error: FileError) => error.status),
      ],
      expected: ['taken', 'taken', 409],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
