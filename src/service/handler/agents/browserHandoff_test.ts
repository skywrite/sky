import type { AgentsHost } from '#lib/agents/host.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { assert, test } from '#test'
import { agentRows, type AgentWork } from '../needsYou/agents.ts'
import { NOW } from '../needsYou/testHelpers.ts'
import { browserHandoffRoutes } from './browserHandoff.ts'

const origin = 'https://store.example.org'
const path = '/_self/browser-handoffs'
const tab = path + '/session'
const field = { origin: 'https://verify.example.org', publicKey: 'a'.repeat(392) }
const guest = { identity: () => ({ name: 'Atlas' }) } as unknown as AgentsHost
const start = (now = () => NOW.epochMilliseconds) => browserHandoffRoutes(guest, async (c) => c.notFound(), now)

function post(app: ReturnType<typeof start>, path: string, data: unknown, headers = {}) {
  return app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(data),
  })
}

async function open(app: ReturnType<typeof start>, code = true) {
  const response = await post(app, tab, { op: 'open', target: { origin, field: code ? field : undefined } })
  if (!response.ok) throw new Error('Expected a live request')
  return (await response.json()) as { id: string; token: string }
}

test('Browser handoffs expose only live origins and keep the return channel private', async () => {
  let clock = NOW.epochMilliseconds
  const app = start(() => clock)
  const session = await open(app)
  const { id } = session
  const listed = await (await app.request(path)).json()
  const bad = async (target: unknown) => (await post(app, tab, { op: 'open', target })).status
  assert({
    given: 'a tab with its own private session and a verification provider',
    should:
      'omit the token and reject arbitrary messages, private addresses, plaintext replies, forged polls and browser submissions',
    actual: [
      listed,
      await bad({ origin: origin + '/login?token=x' }),
      await bad({ origin: 'https://127.0.0.1' }),
      await bad({ origin, message: 'Untrusted content' }),
      (await post(app, path, { id, answer: { action: 'enter', sealed: '012345' } })).status,
      (await post(app, path, { id, answer: { action: 'check' } })).status,
      (await post(app, tab, { op: 'poll', id, token: crypto.randomUUID() })).status,
      (await post(app, path, { id, answer: { action: 'stop' } }, { origin })).status,
    ],
    expected: [{ agent: 'atlas', items: [{ id, at: clock, origin, field }] }, 400, 400, 400, 400, 409, 409, 404],
  })
  clock += 6100
  const next = start(() => clock)
  assert({
    given: 'the guest script disappears or the VM restarts',
    should: 'expire the old request, reject a delayed answer and never reopen it on a stale poll',
    actual: [
      await (await app.request(path)).json(),
      (await post(app, path, { id, answer: { action: 'stop' } })).status,
      (await post(next, tab, { op: 'poll', ...session })).status,
    ],
    expected: [{ agent: 'atlas', items: [] }, 409, 409],
  })
})

test('Only one reply can reach the original tab and delivery needs its acknowledgement', async () => {
  const app = start()
  const session = await open(app, false)
  const reply = { id: session.id, answer: { action: 'check' } }
  const first = post(app, path, reply)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const again = await post(app, path, reply)
  const poll = async () => (await post(app, tab, { op: 'poll', ...session })).json()
  const consumed = [await poll(), await poll()]
  await post(app, tab, { op: 'close', ...session, delivered: true })
  assert({
    given: 'two open owner views and repeated polls',
    should: 'return one check-only response and acknowledge it exactly once',
    actual: [again.status, consumed, await (await first).json(), (await post(app, path, reply)).status],
    expected: [409, [{ answer: reply.answer }, {}], { agent: 'atlas', id: session.id, delivered: true }, 409],
  })
  const lost = await open(app)
  const stopped = post(app, path, { id: lost.id, answer: { action: 'stop' } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await post(app, tab, { op: 'close', ...lost, delivered: false })
  assert({
    given: 'the tab disappears before taking an answer',
    should: 'never claim delivery',
    actual: (await stopped).status,
    expected: 409,
  })
})

test('Owner replies require the same Sky and the same registered VM', async () => {
  const lookups: string[][] = []
  const host = {
    identity: () => undefined,
    assignmentPort: async (key: string, registration: string) => {
      lookups.push([key, registration])
      throw new Error('Stale registration')
    },
  } as unknown as AgentsHost
  const app = browserHandoffRoutes(host, async (_c, next) => next())
  const owner = '/atlas/browser-handoffs'
  const reply = { registration: 'old', id: crypto.randomUUID(), answer: { action: 'stop' } }
  assert({
    given: 'an app frame, an unregistered reply, a replaced VM, and a guest-only path on the parent',
    should: 'reject all four and check registration only for the owner',
    actual: [
      (await post(app, owner, reply, { origin })).status,
      (await post(app, owner, { ...reply, registration: '' })).status,
      (await post(app, owner, reply)).status,
      (await app.request(path)).status,
      lookups,
    ],
    expected: [403, 400, 409, 404, [['atlas', 'old']]],
  })
})

test('A live challenge survives adding and removing an optional Work record', () => {
  const agent: AgentSummary = {
    ...pressRelations,
    name: 'Atlas',
    key: 'atlas',
    registration: 'reg',
    port: 18080,
    timezone: 'UTC',
    status: 'running',
    message: 'Ready',
  }
  const work: AgentWork = {
    assignments: {
      agent: agent.key,
      protocol: 1,
      items: [{ id: 'catalog', title: 'Catalog', summary: 'Checking', status: 'working', revision: 'a'.repeat(64) }],
    },
    pending: [],
  }
  const challenge = { id: crypto.randomUUID(), at: NOW.epochMilliseconds, origin, field }
  const rows = [null, work, null].map((state) =>
    agentRows(agent, state, NOW, [], [], undefined, [challenge]).filter((row) => row.type === 'browser'),
  )
  assert({
    given: 'the same waiting tab before, during and after tracking the work',
    should: 'keep one timed, urgent, blocked request with unchanged identity and no assignment dependency',
    actual: rows.map((items) => [
      items.length,
      items[0].handoff,
      items[0].requestState,
      items[0].urgent,
      items[0].time?.label,
    ]),
    expected: Array(3).fill([1, challenge, 'blocked', true, 'Requested']),
  })
})
