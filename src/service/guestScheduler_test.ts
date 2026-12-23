import { logger } from '#shared/log.ts'
import { assert, test } from '#test'
import { hold } from './activity.ts'
import { guestScheduler, workerProgress } from './guestScheduler.ts'

test('Recovery needs a new scheduled result even if the last saved pass was successful', () => {
  const progress = workerProgress()
  const complete = (id: string) => ({ id, status: 'complete' as const, result: {} })
  const afterRestart = workerProgress()
  assert({
    given: 'an old result, a long job, a replacement, a failure and a service restart during the next pass',
    should: 'accept completion only for an observed worker and reconnect to work already running',
    actual: [
      progress(complete('old'), 'first'),
      progress({ id: 'first', status: 'running' }, 'first'),
      progress(complete('other'), 'second'),
      progress(complete('second'), 'third'),
      progress({ id: 'third', status: 'failed' }, 'fourth'),
      afterRestart({ id: 'fourth', status: 'running' }, 'fourth'),
      afterRestart(complete('fourth'), 'fifth'),
    ],
    expected: ['checked', 'checked', 'checked', 'completed', undefined, 'checked', 'completed'],
  })
})

test('A stalled guest scheduler cannot overlap itself or authorize a restart during other work', async () => {
  const wait = Promise.withResolvers<void>()
  let upgrading = false
  let checks = 0
  const scheduler = guestScheduler(
    async () => {
      checks++
      await wait.promise
      return 'checked'
    },
    logger('test'),
    () => upgrading,
  )
  const sync = hold('sync')
  const first = scheduler.run()
  const syncing = scheduler.busy()
  sync()
  const waitingOnItself = scheduler.busy()
  await scheduler.run()
  const started = checks
  upgrading = true
  wait.resolve()
  await first
  await scheduler.run()
  const paused = [checks, scheduler.busy()]
  upgrading = false
  await scheduler.run()
  assert({
    given: 'a blocked sync, a stuck scheduling call, a second tick, an upgrade and resumed scheduling',
    should: 'schedule independently, honor other holds, and wait for upgrade admission',
    actual: [syncing, waitingOnItself, started, paused, checks, scheduler.busy()],
    expected: [true, false, 1, [1, true], 2, false],
  })
})
