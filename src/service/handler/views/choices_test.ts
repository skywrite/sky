import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentsHost } from '#lib/agents/host.ts'
import { atomicWrite, hash, readOptional } from '#lib/outbox/files.ts'
import type { AppDecision } from '#lib/views/decisions.ts'
import { assert, test } from '#test'
import * as bridge from '../agents/bridge.ts'
import { drainLegacyChoices } from './choices.ts'
import { agentPublications } from './publications.ts'

async function journal(
  dir: string,
  owner: { key: string; registration: string; slug: string; workId: string },
  events: AppDecision[],
) {
  const path = join(dir, hash(JSON.stringify([owner.key, owner.registration, owner.slug, owner.workId])) + '.json')
  await atomicWrite(path, JSON.stringify({ events, delivered: 0 }))
  return async () => events.length - JSON.parse((await readOptional(path))!).delivered
}

test('A server upgrade delivers any pending snapshot receipt to the original work', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-choice-transfer-'))
  const target = { key: 'atlas', registration: 'reg', workId: 'one', slug: 'trails' }
  const host = {
    withAgent: (_key: string, fn: (item: typeof target) => unknown) => fn(target),
  } as unknown as AgentsHost
  const choice: AppDecision = {
    id: 'a',
    title: 'Cedar',
    value: 'Keep',
    requestId: randomUUID(),
    revision: 'a'.repeat(64),
  }
  const live = spyOn(bridge, 'agentApp').mockResolvedValue({
    protocol: 1,
    agent: target.key,
    port: 1234,
    app: {
      title: 'Trails',
      slug: target.slug,
      source: 'agent',
      kind: 'app',
      revision: 'b'.repeat(64),
      server: 'running',
      workId: target.workId,
      createdAt: '2030-01-01',
      updatedAt: '2030-01-01',
    },
  })
  const send = spyOn(bridge, 'chatRequest').mockImplementation(async (_host, agent, input) => {
    if (!input) throw new Error('Missing input.')
    return {
      protocol: 1,
      agent,
      items: [],
      turns: [
        {
          text: input.text,
          requestId: input.requestId,
          reply: 'Saved.',
          at: '2030-01-01 12:00',
          workId: target.workId,
        },
      ],
    }
  })
  try {
    const pending = await journal(join(dir, 'choices'), target, [choice])
    const publications = agentPublications(dir, host)
    const release = await publications.open(target.key, target.slug)
    for (let i = 0; i < 100 && (await pending()); i++) await delay(10)
    const input = send.mock.calls[0]?.[2]
    assert({
      given: 'an offline click and an app that now runs on the agent',
      should: 'retry the same event with its old revision and leave the hosted frame without a snapshot writer',
      actual: [input?.requestId, input?.app?.revision, await pending(), release?.app.server],
      expected: [choice.requestId, choice.revision, 0, 'running'],
    })
  } finally {
    live.mockRestore()
    send.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})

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
    const pending = await journal(dir, owner, [first, next, undo])
    await drainLegacyChoices(dir, host)(owner).catch(() => {})
    const offline = await pending()
    const resume = drainLegacyChoices(dir, host)
    await resume({ ...owner, registration: 'reg-2' })
    await resume({ ...owner, workId: 'two' })
    const isolated = await pending()
    await Promise.all([resume(owner), resume(owner)])
    await drainLegacyChoices(dir, host)(owner)
    assert({
      given: 'a missed receipt, other deployments, an undo and concurrent retries',
      should: 'isolate deployments and preserve each receipt ID and its order across restart',
      actual: [offline, isolated, attempts, await pending()],
      expected: [3, 3, [first.requestId, first.requestId, next.requestId, undo.requestId], 0],
    })
  } finally {
    send.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})

test('Only live listings replace a registration’s offline app names', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-server-labels-'))
  const host = {} as AgentsHost
  const agent = {
    key: 'atlas',
    name: 'Atlas',
    status: 'running',
    registration: 'one',
  } as import('#lib/agents/types.ts').AgentSummary
  const report = {
    protocol: 1 as const,
    agent: agent.key,
    apps: [
      {
        slug: 'proofs',
        title: 'Proofs',
        source: 'agent' as const,
        kind: 'app' as const,
        revision: 'a'.repeat(64),
        createdAt: '2030-01-01',
        updatedAt: '2030-01-01',
        server: 'running' as const,
      },
    ],
  }
  const live = spyOn(bridge, 'agentApps').mockResolvedValue(report)
  try {
    const catalog = agentPublications(dir, host)
    const online = await catalog.list(agent)
    const offline = await agentPublications(dir, host).list({ ...agent, status: 'stopped' })
    const other = await catalog.list({ ...agent, status: 'stopped', registration: 'two' })
    live.mockResolvedValue({ ...report, apps: [] })
    await catalog.list(agent)
    const removed = await catalog.list({ ...agent, status: 'stopped' })
    assert({
      given: 'an online agent, an outage, a replaced registration and a confirmed empty listing',
      should: 'retain only the offline label for the original registration until the app has been removed',
      actual: [online.items[0]?.server, offline.items[0]?.title, offline.items[0]?.server, other.items, removed.items],
      expected: ['running', 'Proofs', 'offline', [], []],
    })
  } finally {
    live.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})
