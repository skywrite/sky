import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentsHost } from '#lib/agents/host.ts'
import { AppChoice, type AppDecision } from '#lib/views/decisions.ts'
import { assert, test } from '#test'
import * as bridge from '../agents/bridge.ts'
import { appChoices } from './choices.ts'

test('A local choice survives a disconnect and delivery resumes in order after restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-choices-'))
  const host = {} as AgentsHost
  const owner = { key: 'atlas', registration: 'reg-1', workId: 'one', slug: 'trails' }
  const first: AppDecision = {
    id: 'a',
    title: 'Cedar',
    value: 'Skip',
    revision: 'a'.repeat(64),
    requestId: randomUUID(),
  }
  const next: AppDecision = { ...first, id: 'b', title: 'Maple', value: 'Keep', requestId: randomUUID() }
  const undo = { ...next, value: null, requestId: randomUUID() }
  const attempts: string[] = []
  const send = spyOn(bridge, 'chatRequest').mockImplementation(
    async (_host, agent, input, _before, _observer, registration) => {
      if (!input || registration !== owner.registration) throw new Error('Wrong target.')
      const { requestId, text } = input
      attempts.push(requestId)
      if (attempts.length === 1) throw new Error('No receipt.')
      return {
        protocol: 1,
        agent,
        items: [],
        turns: [{ requestId, text, at: '2026-01-01 12:00', reply: 'Saved.', workId: owner.workId }],
      }
    },
  )
  try {
    const pending = appChoices(dir, host)(owner)
    await pending.record(first)
    const offline = await pending.state(true)
    const resume = appChoices(dir, host)
    const queue = resume(owner)
    await queue.record(first)
    const conflict = await queue.record({ ...first, value: 'Keep' }).then(
      () => false,
      () => true,
    )
    await queue.record(next)
    await queue.record(undo)
    await Promise.all([queue.state(true), queue.state(true)])
    const state = await appChoices(dir, host)(owner).state()
    assert({
      given: 'a missed receipt, retry, reused ID with different text, undo and concurrent flushes',
      should: 'keep exactly one event per decision, isolate deployments and preserve the receipt ID on retry',
      actual: [
        offline.pending,
        !!offline.error,
        conflict,
        attempts,
        state.choices,
        state.last,
        state.pending,
        (await resume({ ...owner, registration: 'reg-2' }).state()).choices,
        (await resume({ ...owner, workId: 'two' }).state()).choices,
      ],
      expected: [
        1,
        true,
        true,
        [first.requestId, first.requestId, next.requestId, undo.requestId],
        { a: 'Skip' },
        { id: 'a', title: 'Cedar' },
        0,
        {},
        {},
      ],
    })
  } finally {
    send.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})

test('The sandbox suggests labels only', () => {
  const valid = { id: 'cedar', title: 'Cedar', options: ['Keep', 'Skip'] }
  assert({
    given: 'one label set and attempted extra fields, invisible control characters, reserved keys or duplicate options',
    should: 'accept only visible choices without a target or approval instructions',
    actual: [
      valid,
      { ...valid, action: 'approve' },
      { ...valid, workId: 'another' },
      { ...valid, title: 'Cedar\nMaple' },
      { ...valid, id: '__proto__' },
      { ...valid, options: ['Keep', 'Keep'] },
    ].map((item) => AppChoice.safeParse(item).success),
    expected: [true, false, false, false, false, false],
  })
})
