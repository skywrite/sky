import { mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from '#test'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { closeJob, openJob } from './jobs.ts'

test('Saved jobs stay private and separate, and abandoned ones are cleared', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sky-jobs-test-'))
  try {
    const daysAgo = async (job: string, days: number) => {
      const seconds = epochMillisecondsNow() / 1000 - days * 86400
      await utimes(join(root, job), seconds, seconds)
    }
    const folder = await openJob('atlas-0', root)
    await writeFile(join(folder, 'session.jsonl'), 'kept')
    await openJob('canceled-0', root)
    await openJob('waiting-0', root)
    await daysAgo('atlas-0', 40)
    await daysAgo('canceled-0', 40)
    await daysAgo('waiting-0', 20)
    const again = await openJob('atlas-0', root)
    const opened = [again === folder, await readdir(again), (await stat(folder)).mode & 0o777, await readdir(root)]
    await closeJob('atlas-0', root)
    await closeJob('atlas-0', root)
    assert({
      given: 'a job reopened after 40 days, one canceled 40 days ago and one waiting for 20 days',
      should: 'keep the reopened job and the waiting one, clear the canceled one and remove a job on request',
      actual: [opened.map((v) => (Array.isArray(v) ? v.sort() : v)), await readdir(root)],
      expected: [[true, ['session.jsonl'], 0o700, ['atlas-0', 'waiting-0']], ['waiting-0']],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
