import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import BrowserTaskCommand, { AGENT_BROWSER_TASK_BLOCKED } from '#commands/all/browser/task.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as appConfig from '#config'
import { assignmentActions } from '#lib/agents/work/assignmentActions.ts'
import { createMoneyStore, MoneyError } from '#lib/money/store.ts'
import { runExecutable } from '#lib/sys/executable.ts'
import { createChatHost } from '#service/handler/chat/createSession.ts'
import { moneyRows } from '#service/handler/needsYou/money.ts'
import * as configLoader from '#shared/config/loader.ts'
import { ownerNotebookRoots } from '#shared/config/notebookRoots.ts'
import { assert, test } from '#test'
import { appCardFixture, exampleCard } from '#test/appCardFixture.ts'
import { withAssignment } from '../../../test/assignmentTrial.ts'
import { createAgentsHost } from '../host.ts'
import { brokerOwnerNotebook, readOwnerDocuments } from '../ownerNotebook.ts'
import { appPayments } from '../payments.ts'
import { machine } from '../runtime.ts'
import { connect } from '../software/channel.ts'
import { beginInstallation, entry, reconcile, record } from '../software/state.ts'
import { pressRelations } from '../types.ts'
import { activityQuery } from './activity.ts'
import { audit, sample } from './auditor.ts'
import { isDiscoverableFormField, webDecision } from './browser.ts'
import { chatBrokerInstructions } from './chat.ts'
import { deliver, nextDeliveryDelay, startDelivery } from './delivery.ts'
import { broker, scrubHostPaths } from './dispatch.ts'
import { createBrokerManager } from './manager.ts'
import { beatFile } from './monitor.ts'
import { createHostResolver, destination, permits, prelude, resolveAllowedHosts } from './network.ts'
import { action, brokerToolAction, ownerCommand, type Account, type Permissions } from './protocol.ts'
import { session, type Session } from './providers.ts'
import { defaults, logEvent, policy, recent, savePolicy, saveRegistry } from './state.ts'

const target = 'C0123456'
const access: Permissions = { targets: [target], read: true, draft: true, send: 'review', deliver: false }
async function setup(runtime?: Parameters<typeof createBrokerManager>[3]) {
  const owner = await mkdtemp(join(tmpdir(), 'sky-test-broker-'))
  const local = join(owner, 'agents', 'atlas')
  const roots = { DIR_BASE: join(owner, 'notes'), DIR_USER_DATA: join(owner, 'data'), DIR_SKY_LOCAL: local }
  const config = { DIR_SKY_LOCAL: owner, agentRoots: () => roots }
  await mkdir(local, { recursive: true })
  await writeFile(
    join(local, 'agent.json'),
    JSON.stringify({ ...pressRelations, name: 'Atlas', key: 'atlas', port: 14000, timezone: 'UTC' }),
  )
  const host = createAgentsHost(config)
  const key = 'atlas'
  const registration = await host.withAgent(key, async (r) => r.registration)
  const b = { owner, roots, key, registration, binary: '' }
  const agent: Account = { id: randomUUID(), home: registration, label: 'Atlas', provider: 'slack', identity: 'T1/U1' }
  const personal: Account = { ...agent, id: randomUUID(), home: 'owner', label: 'Jane Doe', identity: 'T1/U2' }
  await saveRegistry(owner, [agent, personal, { ...agent, id: randomUUID(), home: 'someone-else', identity: 'T1/U3' }])
  const manager = createBrokerManager(host, config, () => () => {}, runtime)
  const grant = async (permissions = access, previous: string | null = null) =>
    manager.profile(key, { registration, action: 'grant', account: agent.id, access: permissions, previous })
  const events: string[] = []
  const open = async (_owner: string, account: Account): Promise<Session> => ({
    ...account,
    async read() {
      return [
        { id: 'one', from: 'Sample', text: 'First' },
        { id: 'two', from: 'Sample', text: 'Second' },
      ]
    },
    async send({ text }) {
      events.push(account.identity + ' ' + text)
      return 'provider-reference'
    },
  })
  return {
    owner,
    local,
    host,
    b,
    manager,
    agent,
    personal,
    grant,
    open,
    events,
    close: async () => {
      manager.disconnect(key)
      await rm(owner, { recursive: true, force: true })
    },
  }
}

test('A harness handoff is an agent observation, never an owner request or a confirmed action', async () => {
  const f = await setup()
  try {
    const api = broker(f.host, f.b, f.open)
    const relay = { kind: 'response', status: 429, format: 'json', code: 'usage_limit_reached' }
    const notice = { op: 'harness.fallback', reason: 'rate_limit', phase: 'started', relay }
    const before = await f.manager.profile('atlas')
    const started = await api.request(notice)
    const finished = await api.request({ ...notice, phase: 'completed' })
    const after = await f.manager.profile('atlas')
    const page = await f.manager.activity('atlas', activityQuery.parse({ period: 'all', feed: 'highlights' }))
    const reports = after.activity.filter((e) => e.operation === notice.op)
    assert({
      given: 'a registered guest reporting a rate limit and a successful recovery with Pi',
      should: 'show the latest result in Work and Highlights, keeping both events and leaving policy alone',
      actual: [
        started.ok,
        finished.ok,
        after.fallback?.detail,
        (await f.manager.fallback('atlas', f.b.registration))?.id,
        await f.manager.fallback('atlas', 'replacement'),
        page.events.filter((e) => e.operation === notice.op).map((e) => e.id),
        reports.map((e) => [e.status, e.evidence, e.turn, e.receipt]),
        after.pending,
        after.version,
        (await policy(f.local, f.b.registration)).requests,
        brokerToolAction.safeParse(notice).success,
        action.safeParse({ ...notice, detail: 'Private text' }).success,
        action.safeParse({ ...notice, relay: { ...relay, code: 'private-code' } }).success,
      ],
      expected: [
        true,
        true,
        'Codex reached a rate limit (HTTP 429, JSON, usage_limit_reached). Pi completed the step.',
        after.fallback?.id,
        undefined,
        [after.fallback?.id],
        Array(2).fill(['observed', 'reported', undefined, undefined]),
        [],
        before.version,
        [],
        false,
        false,
        false,
      ],
    })
  } finally {
    await f.close()
  }
})

test('Process sampling can attach to a running guest without the TCP gateway or a responding guest service', async () => {
  const steps: string[] = []
  let verified = false
  const f = await setup({
    findSmolvm: async () => '/mock/smolvm',
    runningMachine: async ({ roots, port }) => {
      steps.push('verify ' + port)
      if (!verified) throw new Error('VM mounts changed')
      return machine('/mock/smolvm', roots)
    },
    monitor: async (binding, done) => {
      steps.push('attach')
      const file = beatFile(binding.roots.DIR_SKY_LOCAL)
      await mkdir(join(binding.roots.DIR_SKY_LOCAL, 'broker'), { recursive: true })
      await writeFile(file, JSON.stringify({ registration: binding.registration, at: 123 }))
      return () => {
        steps.push('stop')
        done()
      }
    },
  })
  const offline = spyOn(f.host, 'assignmentPort').mockRejectedValue(new Error('Guest service offline'))
  try {
    await f.manager.prepare(f.b.key)
    const first = await f.manager.profile(f.b.key)
    verified = true
    await f.manager.prepare(f.b.key)
    await f.manager.prepare(f.b.key)
    const live = await f.manager.profile(f.b.key)
    await f.manager.profile(f.b.key, {
      registration: f.b.registration,
      action: 'settings',
      version: live.version,
      settings: { ...live.settings, monitor: false },
    })
    await f.manager.prepare(f.b.key)
    const off = await f.manager.profile(f.b.key)
    assert({
      given: 'an invalid VM, then a verified VM without mediation, and finally an opt-out',
      should: 'attach once after verification, report the heartbeat separately and stop on opt-out',
      actual: [steps, first.heartbeat, live.network, live.connected, live.heartbeat, off.heartbeat],
      expected: [['verify 14000', 'verify 14000', 'attach', 'stop'], undefined, false, false, 123, undefined],
    })
  } finally {
    offline.mockRestore()
    await f.close()
  }
})

test('Account scope, hosted approval and one-time delivery survive a worker restart', async () => {
  const f = await setup()
  try {
    const report = await f.grant()
    const worker = broker(f.host, f.b, f.open)
    const listing = await worker.request({ op: 'accounts' })
    const body = { op: 'send', target, account: f.agent.id, text: 'Original text' }
    const denied = await Promise.all([
      worker.request({ ...body, account: f.personal.id }),
      worker.request({ ...body, target: 'C999999' }),
      worker.request({ ...body, identity: 'T1/U2' }),
      worker.request({ ...body, approved: true }),
    ])
    const review = await worker.request(body)
    const duplicate = await worker.request(body)
    assert({
      given: 'a missing grant, an out-of-scope target, malformed requests and a pending send',
      should: 'return stable reasons and never direct a second attempt at a pending operation',
      actual: [denied.map((r) => r.diagnostic?.rule), review.diagnostic?.rule, duplicate.diagnostic?.retryable],
      expected: [['grant', 'grant', 'invalid_request', 'invalid_request'], 'review', false],
    })
    const status = { op: 'review.status', reference: review.reference }
    const pending = await worker.request(status)
    body.text = 'Changed later'
    const next = broker(f.host, f.b, f.open)
    const decisions = await Promise.all([next.review(review.reference!, true), next.review(review.reference!, true)])
    const history = await recent(f.local)
    const resolved = await next.request(status)
    assert({
      given: 'a queued send, a broker restart and one confirmed provider response',
      should: 'return only the review state without resending or exposing the message',
      actual: [pending.state, resolved.state, resolved.content, resolved.messages, f.events.length],
      expected: ['pending', 'completed', undefined, undefined, 1],
    })
    const messages = await worker.request({ op: 'read', account: f.agent.id, target, query: 'second' })
    const draft = await worker.request({ ...body, op: 'draft' })
    const reopened = await next.request({ op: 'openDraft', target, account: f.agent.id, reference: draft.reference })
    assert({
      given: 'a draft stored under this grant',
      should: 'reopen it without contacting the provider',
      actual: JSON.parse(reopened.content!).text,
      expected: body.text,
    })
    const delivery = await deliver(f.b.roots.DIR_BASE, listing.accounts![0], target, messages.messages![0])
    const duplicateFile = await deliver(f.b.roots.DIR_BASE, listing.accounts![0], target, messages.messages![0])
    assert({
      given: 'two members of one workspace, a separate registration, a repeated request and concurrent approvals',
      should:
        'keep the personal identity hidden, bind approval to the original body and retain metadata outside the notebook',
      actual: [
        report.accounts.length,
        listing.accounts?.map((a) => a.label),
        denied.every((r) => !r.ok),
        duplicate.reference === review.reference,
        decisions.filter((r) => r.ok).length,
        f.events,
        history.some((e) => e.detail.includes('provider-reference')),
        JSON.stringify(history).includes('Original text'),
        messages.messages?.map((m) => m.id),
        draft.ok,
        delivery,
        duplicateFile,
        await readdir(f.b.roots.DIR_BASE),
      ],
      expected: [
        2,
        ['Atlas'],
        true,
        true,
        1,
        ['T1/U1 Original text'],
        true,
        false,
        ['two'],
        true,
        true,
        false,
        ['messages'],
      ],
    })
  } finally {
    await f.close()
  }
})
test('A turn links owner work to an independently authorized broker action and receipt', async () => {
  const f = await setup()
  try {
    const grant = (await f.grant()).grants[0].id
    const turn = randomUUID()
    const request = { op: 'send', account: f.agent.id, target, text: 'Private message' }
    const done = await f.manager.beginWork('atlas', 'chat', turn)
    const worker = broker(f.host, f.b, f.open)
    const fake = await worker.request({ turn, request, trace: turn, actor: 'owner', evidence: 'confirmed' })
    const pending = await worker.request({ turn, request })
    await done(true)
    const page = (filter: object) => f.manager.activity('atlas', activityQuery.parse({ period: 'all', ...filter }))
    const before = await page({ turn })
    await broker(f.host, f.b, f.open).review(pending.reference!, true)
    const chain = await page({ trace: pending.reference })
    const [result, started, approval, queued] = chain.events
    const access = await page({ grant })
    assert({
      given: 'a guest trying to set its own trace, a legitimate chat turn, review and a worker restart',
      should: 'keep host authority separate and link the grant, approval and provider receipt without the message',
      actual: [
        fake.ok,
        before.events.length,
        JSON.stringify(before).includes(request.text),
        chain.events.length,
        result.trace !== turn,
        result.ref === started.id,
        result.receipt,
        result.account?.owner,
        result.account?.id,
        result.evidence,
        approval.actor,
        approval.operation,
        queued.approval,
        chain.events.every((e) => e.turn === turn && e.grant === grant),
        access.events.some((e) => e.operation === 'grant'),
        chain.counts.sends,
        f.events.length,
      ],
      expected: [
        false,
        3,
        false,
        4,
        true,
        true,
        'provider-reference',
        'agent',
        f.agent.id,
        'confirmed',
        'owner',
        'approve',
        pending.reference,
        true,
        true,
        1,
        1,
      ],
    })
  } finally {
    await f.close()
  }
})
test('Revoke and replace invalidate queued actions, including a request mid-connection', async () => {
  const f = await setup()
  try {
    const first = await f.grant()
    const worker = broker(f.host, f.b, f.open)
    const body = { op: 'send', target, account: f.agent.id, text: 'Sample' }
    const pending = await worker.request(body)
    const current = await f.grant({ ...access, send: 'allow' }, first.grants[0].id)
    const changed = await f.manager.activity('atlas', activityQuery.parse({ trace: pending.reference, period: 'all' }))
    assert({
      given: 'pending approval under the old grant',
      should: 'retain the reason it ended',
      actual: changed.events.map((e) => e.operation),
      expected: ['invalidate', 'send'],
    })
    const stale = await worker.review(pending.reference!, true)
    const immediate = await worker.request(body)
    const interrupted = await broker(f.host, f.b, async (...args) => {
      await f.manager.profile(f.b.key, {
        action: 'revoke',
        registration: f.b.registration,
        account: f.agent.id,
        grant: current.grants[0].id,
      })
      return f.open(...args)
    }).request(body)
    const replacement = await broker(f.host, { ...f.b, registration: 'changed' }, f.open).request({ op: 'accounts' })
    const old = await f.manager
      .profile('atlas', { action: 'settings', registration: 'changed', version: 0, settings: defaults })
      .catch(() => false)
    assert({
      given: 'a changed grant, a revoked session and a reused agent name',
      should: 'deliver only the one request made during an active automatic grant',
      actual: [stale.ok, immediate.ok, interrupted.ok, replacement.ok, old, f.events],
      expected: [false, true, false, false, false, ['T1/U1 Sample']],
    })
  } finally {
    await f.close()
  }
})
test('A failed write is never retried and connection limits persist', async () => {
  const f = await setup()
  try {
    const state = await policy(f.local, f.b.registration)
    state.settings.requestsPerHour = 1
    await savePolicy(f.local, state)
    await f.grant({ ...access, send: 'allow' })
    let attempts = 0
    const worker = broker(f.host, f.b, async (...args) => ({
      ...(await f.open(...args)),
      async send() {
        attempts++
        throw new Error('private detail')
      },
    }))
    const failed = await worker.request({ op: 'send', account: f.agent.id, target, text: 'Example' })
    const report = await f.manager.activity('atlas', activityQuery.parse({ period: 'all', category: 'uncertain' }))
    assert({
      given: 'an unconfirmed send with AI review off',
      should: 'call attention to it locally without diagnostics',
      actual: [
        report.events[0].evidence,
        report.counts.uncertain,
        report.counts.sends,
        JSON.stringify(report).includes('private detail'),
      ],
      expected: ['unconfirmed', 1, 0, false],
    })
    const next = await broker(f.host, f.b, f.open).request({ op: 'read', account: f.agent.id, target })
    const discovery = await broker(f.host, f.b, f.open).request({ op: 'accounts' })
    assert({
      given: 'a timeout after dispatch and a new process',
      should:
        'keep the result uncertain without leaking diagnostics, report retryAfterSeconds, and keep polls available',
      actual: [
        attempts,
        failed.ok,
        failed.message.includes('private detail'),
        next.message.includes('limit'),
        (next.retryAfterSeconds ?? 0) > 0 && (next.retryAfterSeconds ?? 0) <= 3600,
        discovery.ok,
      ],
      expected: [1, false, false, true, true, true],
    })
  } finally {
    await f.close()
  }
})
test('Gateway authorization uses only the destination and the authenticated launch', () => {
  const secret = Buffer.alloc(32, 4)
  const header = Buffer.alloc(81)
  header.write('SMOLMEG2')
  secret.copy(header, 8)
  header[72] = 4
  header.writeUInt16BE(443, 73)
  header.set([203, 0, 113, 7], 75)
  const text = Buffer.from('GET /private HTTP/1.1\r\nHost: example.com\r\n\r\n')
  header.writeUInt16BE(text.length, 79)
  const packet = Buffer.concat([header, text])
  const flow = prelude(packet, secret)!
  let rejected = false
  try {
    prelude(packet, Buffer.alloc(32))
  } catch {
    rejected = true
  }
  const policy = { ...defaults, network: 'restrict' as const, destinations: ['203.0.113.7:443'] }
  assert({
    given: 'partial frames, the wrong token and a guest-reported HTTP name',
    should: 'block other addresses and ports and discard the payload',
    actual: [
      prelude(header, secret),
      rejected,
      flow.host,
      JSON.stringify(flow).includes('private'),
      permits(policy, flow),
      permits({ ...policy, paused: true }, flow),
      permits(policy, { ...flow, port: 80 }),
      permits(policy, { ...flow, ip: '203.0.113.8' }),
      destination('example.com'),
      destination('api.example.com:443'),
      destination('Example.com'),
      destination('*.example.com'),
      destination('localhost'),
      destination('printer.local'),
      destination('127.0.0.1:0'),
    ],
    expected: [
      undefined,
      true,
      'example.com',
      false,
      true,
      false,
      false,
      false,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ],
  })
})
test('Browser actions need a named site and distinct allowed form destination', () => {
  const settings = {
    ...defaults,
    browserSites: ['example.com'],
    publish: 'review' as const,
    publishAt: ['https://example.com/post'],
  }
  const input = {
    op: 'submit' as const,
    url: 'https://example.com/',
    form: 0,
    purpose: 'publish' as const,
    destination: settings.publishAt[0],
    fields: [{ name: 'text', value: 'Sample' }],
  }
  const unsafe = [
    'https://127.0.0.1/',
    'https://example.com:4000/',
    'https://account@example.com/',
    'file:///tmp/sample',
    'https://example.com.evil.org/',
  ]
  const rejected = unsafe.map((url) => {
    try {
      webDecision({ ...input, url }, settings)
      return false
    } catch {
      return true
    }
  })
  assert({
    given: 'a public site and one approved publishing endpoint',
    should: 'separate account creation, credentials, guest review and arbitrary URLs',
    actual: [
      rejected.every(Boolean),
      webDecision(input, settings),
      webDecision({ ...input, purpose: 'signup' }, settings),
      webDecision({ ...input, fields: [{ name: 'password', value: 'sample' }] }, settings),
      action.safeParse({ op: 'review', approve: true }).success,
      ownerCommand.safeParse({
        action: 'review',
        approve: true,
        id: randomUUID(),
        registration: 'example',
        text: 'changed',
      }).success,
    ],
    expected: [true, 'review', 'off', 'off', false, false],
  })
})
test('A blocked page names its site and where the owner can allow it', () => {
  const settings = { ...defaults, browserSites: ['example.com'] }
  const reason = (url: string) => {
    try {
      return webDecision({ op: 'browse', url }, settings)
    } catch (error) {
      return (error as Error).message
    }
  }
  const blocked = reason('https://parks.example.org/list')
  assert({
    given: 'a page on a site the owner has not allowed, an inexact address and an allowed page',
    should: 'name the site and the setting, ask for an exact address and open the allowed page',
    actual: [
      blocked.startsWith('parks.example.org isn’t on'),
      blocked.includes('Profile, then Browser and Sign-ins'),
      reason('https://Example.com/list'),
      reason('https://example.com/list'),
    ],
    expected: [true, true, 'Use an exact HTTPS address, such as https://example.com/page.', 'allow'],
  })
})
test('Package planning, review and installation have one history and omit diagnostic output', async () => {
  const f = await setup()
  try {
    const { roots, registration } = f.b
    const { state } = await reconcile(roots, registration)
    const plan = entry('install', ['ffmpeg'])
    await beginInstallation(roots, plan, 'automatic', 'agent')
    await record(roots, state, { ...plan, status: 'review' })
    const task = { ...entry('install', plan.packages), reviewed: plan.id }
    await beginInstallation(roots, task, 'review', 'owner')
    await record(roots, state, { ...task, status: 'complete', message: 'Private diagnostic' })
    const page = await f.manager.activity('atlas', activityQuery.parse({ period: 'all', trace: plan.id }))
    assert({
      given: 'a software action requiring review',
      should: 'tie the result to the owner decision and guest request',
      actual: [
        page.events.map((e) => e.status),
        page.events[0].packages,
        page.events[0].evidence,
        JSON.stringify(page).includes('Private diagnostic'),
      ],
      expected: [['complete', 'started', 'allowed', 'review', 'started'], ['ffmpeg'], 'reported', false],
    })
  } finally {
    await f.close()
  }
})
test('AI review is off by default and findings cite observed activity', async () => {
  const f = await setup()
  try {
    let calls = 0
    const analyze = async (events: { id: string }[]) => {
      calls++
      return {
        findings: [
          { reason: 'Check destination', evidence: [events[0].id] },
          { reason: 'No evidence', evidence: ['unknown'] },
        ],
      }
    }
    const event = await logEvent(f.local, 'network', 'denied', '203.0.113.5:443')
    await audit(f.host, f.b, false, analyze)
    const disabled = calls
    await f.manager.profile('atlas', {
      action: 'settings',
      version: 0,
      settings: { ...defaults, auditor: true },
      registration: f.b.registration,
    })
    await audit(f.host, f.b, false, analyze)
    await audit(f.host, f.b, false, analyze)
    const { findings } = await f.manager.profile('atlas')
    const controls = await f.manager.activity('atlas', activityQuery.parse({ period: 'all', policy: 1 }))
    assert({
      given: 'a historical policy version',
      should: 'show the selected controls without any configured form URLs or secrets',
      actual: controls.events.map((e) => e.controls),
      expected: [
        {
          network: 'observe',
          paused: false,
          monitor: true,
          auditor: true,
          publish: 'off',
          signup: 'off',
          requestsPerHour: 240,
        },
      ],
    })
    assert({
      given: 'one network event and two scheduled checks',
      should: 'only review opted-in activity once and display supported findings',
      actual: [disabled, calls, findings.map((x) => [x.detail, x.ref, x.evidence, x.citations])],
      expected: [0, 1, [['Check destination · 203.0.113.5:443', event.id, 'inferred', [event.id]]]],
    })
  } finally {
    await f.close()
  }
})
test('Slack keeps two members of one workspace separate at the provider boundary', async () => {
  const requests: string[] = []
  const mocked = spyOn(globalThis, 'fetch').mockImplementation((async (url: unknown, init: RequestInit) => {
    const auth = new Headers(init.headers).get('authorization')!
    requests.push(auth)
    if (String(url).endsWith('/auth.test'))
      return Response.json({
        ok: true,
        user: 'Atlas',
        team: 'Example',
        user_id: auth.endsWith('sample') ? 'U1' : 'U2',
        team_id: 'T1',
      })
    return Response.json({ ok: true, channel: target, ts: '172.3' })
  }) as typeof fetch)
  try {
    const agent = await session({ provider: 'slack', token: 'xoxp-sample' })
    const owner = await session({ provider: 'slack', token: 'xoxp-other' })
    const result = await agent.send({ op: 'send', account: randomUUID(), target, text: 'Sample' }, async () => {})
    assert({
      given: 'two Slack accounts with one workspace ID',
      should: 'send with only the selected account',
      actual: [agent.identity, owner.identity, result, requests.at(-1)],
      expected: ['T1/U1', 'T1/U2', '172.3', 'Bearer xoxp-sample'],
    })
  } finally {
    mocked.mockRestore()
  }
})

test('Gmail scopes incoming content to an exact correspondent and checks the sender before sending', async () => {
  const calls: string[] = []
  let mime = '',
    checks = 0
  const mocked = spyOn(globalThis, 'fetch').mockImplementation((async (url: unknown, init?: RequestInit) => {
    const { pathname } = new URL(String(url))
    calls.push(pathname)
    if (pathname === '/token') return Response.json({ access_token: 'sample', expires_in: 3600 })
    if (pathname.endsWith('/userinfo'))
      return Response.json({ sub: 'sample-account', email: 'atlas@example.com', email_verified: true })
    if (pathname.endsWith('/profile')) return Response.json({ emailAddress: 'atlas@example.com' })
    if (pathname.endsWith('/messages')) return Response.json({ messages: [{ id: 'a' }, { id: 'b' }] })
    if (pathname.endsWith('/send')) {
      const body = JSON.parse(String(init?.body))
      mime = Buffer.from(body.raw, 'base64url').toString()
      return Response.json({ id: 'sent' })
    }
    const id = pathname.split('/').at(-1)
    return Response.json({
      id,
      threadId: 'f',
      payload: {
        mimeType: 'text/plain',
        body: { data: Buffer.from('Incoming').toString('base64url') },
        headers: [
          { name: 'From', value: id === 'a' ? 'Jane Doe <jane@example.com>' : 'elsewhere@example.com' },
          { name: 'Message-ID', value: '<sample@example.com>' },
          { name: 'Subject', value: 'Example' },
        ],
      },
    })
  }) as typeof fetch)
  try {
    const gmail = await session({
      provider: 'gmail',
      client: { clientId: 'example', clientSecret: 'example' },
      refresh: 'sample',
    })
    const request = { account: randomUUID(), target: 'jane@example.com' }
    const read = await gmail.read({ op: 'read', ...request })
    const send = { ...request, op: 'send' as const, text: 'Example', subject: 'Re: Example' }
    const denied = await gmail
      .send({ ...send, replyTo: 'b' }, async () => {})
      .then(
        () => false,
        () => true,
      )
    await gmail.send({ ...send, replyTo: 'a' }, async () => {
      checks++
    })
    assert({
      given: 'mixed results and a reply to a sender outside the grant',
      should: 'return only the permitted sender and post the intended reply once',
      actual: [
        read.map((m) => m.id),
        denied,
        calls.filter((c) => c.endsWith('/send')).length,
        checks,
        mime.includes('From: atlas@example.com'),
        mime.includes('To: jane@example.com'),
        mime.includes('In-Reply-To: <sample@example.com>'),
      ],
      expected: [['a'], true, 1, 1, true, true, true],
    })
  } finally {
    mocked.mockRestore()
  }
})

test('Telegram messages cannot cross accounts through Beeper', async () => {
  const { KeychainSecretsProvider } = await import('#lib/secrets/KeychainSecretsProvider.ts')
  const { createSecret } = await import('#lib/secrets/marshal.ts')
  const grant = spyOn(KeychainSecretsProvider.prototype, 'get').mockResolvedValue(
    createSecret(JSON.stringify({ token: 'sample' })),
  )
  let sent = 0
  const mocked = spyOn(globalThis, 'fetch').mockImplementation((async (url: unknown, init: RequestInit) => {
    const { pathname } = new URL(String(url))
    if (pathname === '/v1/accounts')
      return Response.json([{ accountID: 'a', network: 'Telegram', user: { id: 'member' } }])
    if (init.method === 'POST') {
      sent++
      return Response.json({ chatID: 'chat', pendingMessageID: 'sample' })
    }
    if (pathname.endsWith('/messages')) {
      const row = {
        id: 'sample',
        chatID: 'chat',
        timestamp: '2025-01-01',
        senderID: 'sender',
        sortKey: '1',
        text: 'Sample',
      }
      return Response.json({
        items: [
          { ...row, accountID: 'a' },
          { ...row, accountID: 'b' },
        ],
        hasMore: false,
      })
    }
    return Response.json({
      id: pathname.split('/').at(-1),
      accountID: pathname.endsWith('/chat') ? 'a' : 'b',
      network: 'Telegram',
      title: 'Example',
    })
  }) as typeof fetch)
  try {
    const client = await session({ provider: 'telegram', accountID: 'a' })
    const account = randomUUID()
    const found = await client.read({ op: 'read', account, target: 'chat' })
    const dispatch = (target: string) => client.send({ op: 'send', target, account, text: 'Sample' }, async () => {})
    const refused = await dispatch('other').then(
      () => false,
      () => true,
    )
    const result = await dispatch('chat')
    assert({
      given: 'a second account and an incorrect conversation',
      should: 'filter foreign messages and verify chat ownership before writing',
      actual: [found.length, refused, result, sent],
      expected: [1, true, 'sample', 1],
    })
  } finally {
    mocked.mockRestore()
    grant.mockRestore()
  }
})

test('Owner chat cannot reuse a draft approval as permission to send', async () => {
  const { chatRequest } = await import('./chat.ts')
  const account = { ...access, personal: true, label: 'Jane Doe', id: randomUUID(), provider: 'slack' as const }
  const calls: string[] = []
  const run = (text: string) =>
    chatRequest(
      text,
      async () => ({ op: 'send' as const, target, account: account.id, text: 'Hello' }),
      async (body) => {
        const { op } = body as { op: string }
        calls.push(op)
        return { ok: true, message: 'Complete', accounts: [account] }
      },
    )
  await run('Approve my draft.')
  await run('Send Hello to ' + target)
  await run('Send Hello as Jane Doe to ' + target)
  assert({
    given: 'incomplete talk about a draft and a fully specified delegated send',
    should: 'ground writes against the latest explicit request',
    actual: calls,
    expected: ['accounts', 'accounts', 'accounts', 'send'],
  })
})

test('Approval execution uses an isolated host worker and consumes an expired request once', async () => {
  const f = await setup()
  try {
    await f.grant()
    const pending = await broker(f.host, f.b, f.open).request({
      op: 'send',
      target,
      account: f.agent.id,
      text: 'No delivery',
    })
    const state = await policy(f.local, f.b.registration)
    state.pending[0].at = 0
    await savePolicy(f.local, state)
    const review = () =>
      f.manager
        .profile('atlas', { action: 'review', registration: f.b.registration, id: pending.reference!, approve: true })
        .then(
          () => 'unexpected',
          (error) => String(error),
        )
    const first = await review()
    const retry = await review()
    assert({
      given: 'a stale owner decision sent through the separate worker twice',
      should: 'refuse it both times and retain the decision',
      actual: [
        first.includes('expired'),
        retry.includes('already resolved'),
        (await f.manager.profile('atlas')).pending.length,
      ],
      expected: [true, true, 0],
    })
  } finally {
    await f.close()
  }
})

test('A separate guest socket exposes only grants, persists activity and rejects owner commands', async () => {
  const { launchBroker } = await import('../software/connection.ts')
  const { requestBroker } = await import('./client.ts')
  const { default: process } = await import('node:process')
  const f = await setup()
  const home = await mkdtemp('/tmp/sky-broker-')
  const shim = join(home, 'relay')
  const socket = join(home, '.sky/broker.sock')
  const ownerNotebookDir = join(f.owner, 'Sky')
  const profile = join(ownerNotebookDir, 'me/about.md')
  await mkdir(join(ownerNotebookDir, 'me'), { recursive: true })
  await writeFile(profile, '# About Me - Jane Doe')
  await mkdir(join(home, '.sky'))
  await writeFile(
    shim,
    '#!/bin/sh\nfor script do :; done\nexport HOME="' +
      home +
      '"\nexec "' +
      process.execPath +
      '" --no-env-file -e "$script"\n',
    { mode: 0o700 },
  )
  const start = () =>
    launchBroker(
      { ...f.b, binary: shim, ownerNotebookDir },
      () => () => {},
      () => {},
      'broker',
    )
  let child = start()
  try {
    const untilReady = async () => {
      for (let i = 0; i < 120 && !child.ready(); i++) await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const initial = await f.grant()
    await untilReady()
    const list = () => requestBroker({ op: 'accounts' }, undefined, socket)
    const accounts = await list()
    const notebook = brokerOwnerNotebook(ownerNotebookRoots(home), (input, signal) =>
      requestBroker(input, signal, socket),
    )
    const before = await readOwnerDocuments(notebook)
    await writeFile(profile, '# About Me - Alex Example')
    const edited = await readOwnerDocuments(notebook)
    await f.manager.profile('atlas', {
      action: 'notebook',
      document: 'about',
      shared: false,
      version: 0,
      registration: f.b.registration,
    })
    const withheld = await readOwnerDocuments(notebook)
    const forged = await fetch('http://localhost/request', {
      unix: socket,
      method: 'POST',
      body: JSON.stringify({ action: 'review', registration: f.b.registration, approve: true }),
    } as RequestInit & { unix: string })
    const denied = (await forged.json()) as { ok: boolean }
    await f.manager.profile('atlas', {
      action: 'revoke',
      registration: f.b.registration,
      account: f.agent.id,
      grant: initial.grants[0].id,
    })
    const revoked = await list()
    child.stop()
    child = start()
    await untilReady()
    const restored = await list()
    assert({
      given: 'the broker socket, live edits and an owner sharing change',
      should: 'read only the current owner view and preserve revocation across a worker restart',
      actual: [before.name, edited.name, withheld.about.status, (await readOwnerDocuments(notebook)).about.status],
      expected: ['Jane Doe', 'Alex Example', 'revoked', 'revoked'],
    })
    assert({
      given: 'the real worker and a synthetic SmolVM transport',
      should: 'prevent forged owner actions and preserve revocation and history across restart',
      actual: [
        accounts.accounts?.map((a) => a.label),
        denied.ok,
        revoked.accounts,
        restored.accounts,
        (await recent(f.local)).some((e) => e.detail.includes('revoked')),
      ],
      expected: [['Atlas'], false, [], [], true],
    })
  } finally {
    child.stop()
    await f.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('A burst of network events preserves prior sends in the review sample', () => {
  const network = Array.from({ length: 300 }, (_, i) => ({
    id: String(i),
    source: 'network' as const,
    at: i,
    status: 'allowed' as const,
    detail: 'example.com',
  }))
  const selection = sample([...network, { ...network[0], id: 'send', source: 'message' }])
  assert({
    given: 'one older send and hundreds of connections',
    should: 'retain the send in a bounded review',
    actual: [selection.length, selection.at(-1)?.id],
    expected: [200, 'send'],
  })
})

test('Activity pages remain stable while new events arrive', async () => {
  const f = await setup()
  try {
    for (let i = 0; i < 86; i++)
      await logEvent(f.local, 'network', 'allowed', '203.0.113.10 · ' + i + ' ' + 'a'.repeat(460))
    const first = await f.manager.profile('atlas')
    await logEvent(f.local, 'network', 'allowed', 'new')
    const older = await f.manager.profile('atlas', undefined, first.before)
    assert({
      given: 'a log crossing read blocks and another event between pages',
      should: 'preserve the original cursor without duplicate rows',
      actual: [
        first.activity.length,
        older.activity.length,
        new Set([...first.activity, ...older.activity].map((e) => e.id)).size,
        older.before,
      ],
      expected: [80, 6, 86, undefined],
    })
  } finally {
    await f.close()
  }
})

test('An assignment can require one extra review without weakening the underlying account grant', async () => {
  const f = await setup()
  try {
    await f.grant({ ...access, send: 'allow' })
    const worker = broker(f.host, f.b, f.open)
    const request = { op: 'send', account: f.agent.id, target, text: 'Catalog ready.', requireReview: true }
    const queued = await worker.request(request)
    const rejected = await worker.request({ ...request, requireReview: false })
    await worker.review(queued.reference!, false)
    const declined = await worker.request({ op: 'review.status', reference: queued.reference })
    const wrong = await worker.request({ ...request, target: 'C9876543' })
    assert({
      given: 'an allowed send with an extra owner review, a decline, and an ungranted target',
      should: 'keep the review one-way and refuse to expand the target grant',
      actual: [queued.ok, !!queued.reference, rejected.ok, declined.state, wrong.ok, !!wrong.reference, f.events],
      expected: [false, true, false, 'denied', false, false, []],
    })
  } finally {
    await f.close()
  }
})

test('The assignment journal, host grant and Needs You share one exact proposal without checkout', async () => {
  const f = await setup()
  try {
    const money = createMoneyStore({ dataDir: join(f.owner, 'money') })
    await money.saveAgentGrant(f.b.key, { level: 'propose' })
    const host = broker(f.host, f.b, f.open, undefined, money)
    const profile = 'Review the catalog.'
    await withAssignment(
      'Request approval for a lamp.',
      async (store, id) => {
        const work = (await store.get(id))!
        const resume = () => assignmentActions(store, work, async (input) => host.request(input))
        const order = {
          action: 'buy' as const,
          product: 'Reading lamp',
          seller: 'Example',
          url: 'https://example.org/lamp',
          currency: 'USD',
          quantity: 1,
          itemCents: 1500,
          shippingCents: 200,
          taxCents: 100,
        }
        const signal = AbortSignal.timeout(5000)
        const result = await resume().purchase(order, signal)
        const duplicate = await resume().purchase({ ...order, requestId: 'another' }, signal)
        const rows = await moneyRows(money)
        const orders = await money.read((state) => state.orders)
        assert({
          given: 'a saved propose-only grant, a verified item with delivery costs and a retry',
          should: 'surface exactly one review of the full amount without a payment attempt',
          actual: [
            result.ok,
            result.state,
            duplicate.reference === result.reference,
            rows.map((r) => r.id),
            orders.map((o) => [o.pricing.totalMinor, o.attempts.length]),
          ],
          expected: [true, 'proposed', true, ['money:order:' + result.reference], [[1800, 0]]],
        })
      },
      undefined,
      profile,
    )
  } finally {
    await f.close()
  }
})

test('The assignment journal reconciles a lost host response without repeating the effect', async () => {
  const f = await setup()
  try {
    await f.grant({ ...access, send: 'allow' })
    const worker = broker(f.host, f.b, f.open)
    await withAssignment('Notify the team.', async (store, id) => {
      const work = (await store.get(id))!
      const signal = AbortSignal.timeout(5000)
      const message = { op: 'send' as const, account: f.agent.id, target, text: 'Ready.' }
      const session = () =>
        assignmentActions(store, work, async (request, _signal, _unix, turn) => {
          const result = await worker.request(turn ? { request, turn } : request)
          if (turn) throw new Error('Connection lost after sending.')
          return result
        })
      await session()
        .request(message, signal)
        .catch(() => {})
      const retry = session()
      await retry.reconcile(signal)
      const result = await retry.request(message, signal)
      assert({
        given: 'a confirmed send whose acknowledgement was lost',
        should: 'recover the saved receipt only once',
        actual: [f.events.length, retry.outstanding().length, result.state, result.reference],
        expected: [1, 0, 'completed', 'provider-reference'],
      })
    })
  } finally {
    await f.close()
  }
})

test('A raw buy obeys the same review choice and a disabled grant does not poison a retry', async () => {
  const f = await setup()
  try {
    const money = createMoneyStore({ dataDir: join(f.owner, 'money') })
    const host = broker(f.host, f.b, f.open, undefined, money)
    const raw = {
      op: 'purchasing.buy',
      requestId: 'order-1',
      listing: {
        url: 'https://example.org/lamp',
        seller: 'Example',
        product: 'Lamp',
        quantity: 1,
        observedPrice: { minor: 100, currency: 'USD' },
      },
    }
    const off = await host.request(raw)
    await money.saveAgentGrant(f.b.key, { level: 'execute_review' })
    const order = await host.request(raw)
    const direct = await host.request({
      op: 'purchasing.purchase',
      requestId: 'submit-1',
      orderRef: order.reference,
      quoteRevision: 1,
    })
    const limits = await host.request({ op: 'purchasing.capabilities' })
    assert({
      given: 'a legacy agent without automatic checkout and a Money grant allowing execution',
      should: 'allow one proposal only, independently of the tool or caller',
      actual: [
        off.state,
        order.state,
        direct.ok,
        limits.capabilities?.canExecute,
        (await money.read((s) => s.orders)).map((o) => o.attempts.length),
      ],
      expected: ['not_started', 'proposed', false, false, [0]],
    })
  } finally {
    await f.close()
  }
})

test('Read-only broker polls do not exhaust requestsPerHour and rate limits return retryAfterSeconds', async () => {
  const f = await setup()
  try {
    const money = createMoneyStore({ dataDir: join(f.owner, 'money') })
    await money.saveAgentGrant(f.b.key, { level: 'propose' })
    const state = await policy(f.local, f.b.registration)
    state.settings.requestsPerHour = 2
    await savePolicy(f.local, state)
    await f.grant({ ...access, send: 'review' })
    const worker = broker(f.host, f.b, f.open, undefined, money)
    const proposed = await worker.request({
      op: 'purchasing.propose',
      requestId: 'order-poll-check',
      listing: {
        url: 'https://example.org/lamp',
        seller: 'Example',
        product: 'Lamp',
        quantity: 1,
        observedPrice: { minor: 500, currency: 'USD' },
      },
    })
    const pendingSend = await worker.request({ op: 'send', account: f.agent.id, target, text: 'Draft note' })
    const limited = await worker.request({ op: 'read', account: f.agent.id, target })
    // Even after exhausting requestsPerHour (2), read-only discovery/status polls remain served by their own bucket.
    const polls = await Promise.all([
      worker.request({ op: 'accounts' }),
      worker.request({ op: 'folders', changes: true }),
      worker.request({ op: 'review.status', reference: pendingSend.reference }),
      worker.request({ op: 'purchasing.status', orderRef: proposed.reference }),
      worker.request({ op: 'purchasing.capabilities' }),
    ])
    assert({
      given: 'an active quota of 2 exhausted by propose + send followed by discovery/status polls',
      should: 'deny the next active read with retryAfterSeconds while serving read-only polls without draining quota',
      actual: [
        proposed.ok,
        !pendingSend.ok && Boolean(pendingSend.reference),
        limited.ok,
        limited.state,
        (limited.retryAfterSeconds ?? 0) >= 1 && (limited.retryAfterSeconds ?? 0) <= 3600,
        polls.map((r) => r.ok),
      ],
      expected: [true, true, false, 'denied', true, [true, true, true, true, true]],
    })
  } finally {
    await f.close()
  }
})

test('Purchasing broker errors scrub accidental host filesystem paths', async () => {
  const f = await setup()
  try {
    const fakeMoney = {
      getAgentGrant: async () => {
        throw new MoneyError(
          'Launch failed at /Applications/Brave Browser.app/Contents/MacOS/Brave Browser using /Users/jane/Library/Application Support/sky',
        )
      },
      read: async () => ({
        id: 'ord-1',
        revision: 1,
        state: 'blocked',
        reasonCode: 'checkout_error',
        reasonMessage: 'Browser profile missing at /Users/jane/.sky/browser and /opt/homebrew/bin/chrome',
        source: { kind: 'agent', agentKey: f.b.key, label: f.b.key },
        item: { product: 'Lamp', seller: 'Example', quantity: 1 },
        pricing: { currency: 'USD', totalMinor: 1000 },
        delivery: { status: 'pending' },
        merchant: { receiptStatus: 'unverified' },
      }),
    }
    const worker = broker(f.host, f.b, f.open, undefined, fakeMoney as never)
    const caps = await worker.request({ op: 'purchasing.capabilities' })
    const status = await worker.request({ op: 'purchasing.status', orderRef: 'ord-1' })
    const scrubbed = scrubHostPaths('Failed at file:///Users/jane/Sky/file.txt and /Applications/Foo Bar.app/bin/run')
    assert({
      given: 'purchasing errors and order reason messages containing macOS host paths',
      should: 'strip all host paths before returning messages to the guest',
      actual: [
        caps.ok,
        caps.message.includes('/Applications/'),
        caps.message.includes('/Users/'),
        status.ok,
        status.message.includes('/Users/'),
        status.message.includes('/opt/homebrew/'),
        scrubbed.includes('/Users/') || scrubbed.includes('/Applications/'),
      ],
      expected: [false, false, false, true, false, false, false],
    })
  } finally {
    await f.close()
  }
})

test('Delivery polling backs off exponentially with zero deliverable accounts and honors retryAfterSeconds', async () => {
  const scheduled: { fn: () => void; ms: number }[] = []
  const calls: string[] = []
  let mode: 'empty' | 'limited' | 'active' = 'empty'
  const account = {
    ...access,
    deliver: true,
    personal: false,
    label: 'Atlas',
    id: randomUUID(),
    provider: 'slack' as const,
  }
  const handle = startDelivery({
    base: '/tmp/unused-delivery-base',
    initialDelayMs: 1000,
    activeIntervalMs: 180_000,
    maxIdleIntervalMs: 1_800_000,
    schedule: (fn, ms) => {
      scheduled.push({ fn, ms })
      return { unref() {} } as unknown as ReturnType<typeof setTimeout>
    },
    call: async (input) => {
      const op = (input as { op: string }).op
      calls.push(op)
      if (mode === 'empty') return { ok: true, message: 'ok', accounts: [{ ...account, deliver: false }] }
      if (mode === 'limited') return { ok: false, message: 'limit', retryAfterSeconds: 900 }
      if (op === 'accounts') return { ok: true, message: 'ok', accounts: [account] }
      return { ok: true, message: 'ok', messages: [] }
    },
  })
  try {
    const flush = async () => {
      const next = scheduled.at(-1)!
      next.fn()
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await flush() // empty #1 -> 360_000
    await flush() // empty #2 -> 720_000
    await flush() // empty #3 -> 1_440_000
    await flush() // empty #4 -> 1_800_000 (capped)
    mode = 'limited'
    await flush() // limited -> max(1_800_000, 900_000) = 1_800_000
    mode = 'active'
    await flush() // active -> resets to 180_000 and reads
    assert({
      given: 'zero deliverable accounts, a rate limit, and then an active deliverable grant',
      should: 'skip read calls and back off up to 30 minutes while idle, then reset on active delivery',
      actual: [
        scheduled.map((s) => s.ms),
        calls,
        nextDeliveryDelay({ routes: 1, idleStreak: 0, retryAfterSeconds: 400 }),
      ],
      expected: [
        [1000, 360_000, 720_000, 1_440_000, 1_800_000, 1_800_000, 180_000],
        ['accounts', 'accounts', 'accounts', 'accounts', 'accounts', 'accounts', 'read'],
        400_000,
      ],
    })
  } finally {
    handle.stop()
  }
})

test('Hostname-aware egress restrict verifies host DNS and blocks spoofed SNI, private rebinding, and Host smuggling', async () => {
  const lookups: string[] = []
  let clock = 10_000
  const resolveHost = createHostResolver(
    async (host) => {
      lookups.push(host)
      if (host === 'api.example.com') {
        return [
          { address: '93.184.216.34', family: 4 },
          { address: '127.0.0.1', family: 4 }, // private rebinding answer must be stripped
        ]
      }
      return []
    },
    () => clock,
  )
  const settings = {
    ...defaults,
    network: 'restrict' as const,
    destinations: ['203.0.113.7:443', 'api.example.com:443'],
  }
  const goodFlow = { machine: 'm1', ip: '93.184.216.34', port: 443, host: 'API.EXAMPLE.COM' }
  const spoofedIpFlow = { machine: 'm1', ip: '93.184.216.99', port: 443, host: 'api.example.com' }
  const privateRebindFlow = { machine: 'm1', ip: '127.0.0.1', port: 443, host: 'api.example.com' }
  const wrongPortFlow = { machine: 'm1', ip: '93.184.216.34', port: 80, host: 'api.example.com' }
  const unlistedHostFlow = { machine: 'm1', ip: '93.184.216.34', port: 443, host: 'other.example.org' }
  const noHintFlow = { machine: 'm1', ip: '93.184.216.34', port: 443 }
  const ipv4Flow = { machine: 'm1', ip: '203.0.113.7', port: 443 }

  const goodResolved = await resolveAllowedHosts(settings, goodFlow, resolveHost)
  const spoofedResolved = await resolveAllowedHosts(settings, spoofedIpFlow, resolveHost)
  const rebindResolved = await resolveAllowedHosts(settings, privateRebindFlow, resolveHost)
  const wrongPortResolved = await resolveAllowedHosts(settings, wrongPortFlow, resolveHost)
  const unlistedResolved = await resolveAllowedHosts(settings, unlistedHostFlow, resolveHost)
  const ipv4Resolved = await resolveAllowedHosts(settings, ipv4Flow, resolveHost)

  // Verify HTTP Host-header smuggling produces no hostHint in prelude()
  const secret = Buffer.alloc(32, 9)
  const hdr = Buffer.alloc(81)
  hdr.write('SMOLMEG2')
  secret.copy(hdr, 8)
  hdr[72] = 4
  hdr.writeUInt16BE(80, 73)
  hdr.set([93, 184, 216, 34], 75)
  const smuggled = Buffer.from('GET / HTTP/1.1\r\nHost: api.example.com\r\nHost: evil.example.org\r\n\r\n')
  hdr.writeUInt16BE(smuggled.length, 79)
  const smuggledFlow = prelude(Buffer.concat([hdr, smuggled]), secret)

  clock += 61_000
  await resolveAllowedHosts(settings, goodFlow, resolveHost)

  assert({
    given: 'exact IPv4 and lowercase hostname allowlist rules with host DNS verification',
    should:
      'permit verified public IP + SNI/Host matches, fail closed on spoofing/rebinding/smuggling, and avoid unlisted DNS lookups',
    actual: {
      goodAllowed: permits(settings, goodFlow, goodResolved),
      noDnsWithoutResolver: permits(settings, goodFlow),
      spoofedDenied: permits(settings, spoofedIpFlow, spoofedResolved),
      rebindDenied: permits(settings, privateRebindFlow, rebindResolved),
      wrongPortDenied: permits(settings, wrongPortFlow, wrongPortResolved),
      unlistedDenied: permits(settings, unlistedHostFlow, unlistedResolved),
      noHintDenied: permits(settings, noHintFlow, goodResolved),
      ipv4AllowedWithoutDns: permits(settings, ipv4Flow, ipv4Resolved),
      smuggledHostIgnored: smuggledFlow?.host,
      dnsLookups: lookups,
    },
    expected: {
      goodAllowed: true,
      noDnsWithoutResolver: false,
      spoofedDenied: false,
      rebindDenied: false,
      wrongPortDenied: false,
      unlistedDenied: false,
      noHintDenied: false,
      ipv4AllowedWithoutDns: true,
      smuggledHostIgnored: undefined,
      dnsLookups: ['api.example.com', 'api.example.com'],
    },
  })
})

test('Guest relay serializes concurrent broker requests in a bounded FIFO queue and passes >64 KB folder writes', async () => {
  const { default: process } = await import('node:process')
  const home = await mkdtemp('/tmp/sky-relay-q-')
  const shim = join(home, 'relay')
  const socket = join(home, '.sky/broker.sock')
  await mkdir(join(home, '.sky'))
  await writeFile(
    shim,
    '#!/bin/sh\nfor script do :; done\nexport HOME="' +
      home +
      '"\nexec "' +
      process.execPath +
      '" --no-env-file -e "$script"\n',
    { mode: 0o700 },
  )
  let ready = false
  let releaseFirst!: () => void
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  let firstStarted!: () => void
  const firstEntered = new Promise<void>((resolve) => {
    firstStarted = resolve
  })
  const order: number[] = []
  let maxBodyLen = 0
  const roots = { DIR_BASE: join(home, 'notes'), DIR_USER_DATA: join(home, 'data'), DIR_SKY_LOCAL: join(home, 'local') }
  const channel = await connect(
    shim,
    roots,
    async (body) => {
      const req = body as { seq?: number; content?: string }
      if (typeof req.content === 'string') maxBodyLen = Math.max(maxBodyLen, req.content.length)
      if (req.seq === 0) {
        firstStarted()
        await firstGate
      }
      if (typeof req.seq === 'number') order.push(req.seq)
      return { ok: true, seq: req.seq, length: req.content?.length ?? 0 }
    },
    () => {},
    () => {
      ready = true
    },
    'broker',
  )
  try {
    for (let i = 0; i < 120 && !ready; i++) await new Promise((resolve) => setTimeout(resolve, 25))
    const send = (payload: object) =>
      fetch('http://localhost/request', {
        unix: socket,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      } as RequestInit & { unix: string })

    // 1 active + 8 queued = 9 accepted in FIFO order; 10th concurrent request gets HTTP 409
    const first = send({ seq: 0 })
    await firstEntered
    const queued = Array.from({ length: 8 }, (_, idx) => send({ seq: idx + 1 }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const overflow = await send({ seq: 99 })
    releaseFirst()
    const responses = await Promise.all([first, ...queued])
    const statuses = responses.map((r) => r.status)

    // Large >64 KB folder write (120 KB content) passes cleanly through guestRelay + channel
    const largeRes = await send({
      op: 'folder.create',
      folder: randomUUID(),
      path: 'large.md',
      content: 'X'.repeat(120_000),
    })
    const largeBody = (await largeRes.json()) as { ok: boolean; length: number }

    assert({
      given: '10 concurrent broker requests and a 120 KB folder.create payload',
      should:
        'serialize 1 active + 8 queued in FIFO order, return 409 only on overflow, and transmit >64 KB frames cleanly',
      actual: [statuses.every((s) => s === 200), order, overflow.status, largeRes.status, largeBody.ok, maxBodyLen],
      expected: [true, [0, 1, 2, 3, 4, 5, 6, 7, 8], 409, 200, true, 120_000],
    })
  } finally {
    channel.stop()
    await rm(home, { recursive: true, force: true })
  }
})

test('Gmail read returns both inbound and outbound thread messages and extracts nested multipart text/plain', async () => {
  const queries: string[] = []
  const mocked = spyOn(globalThis, 'fetch').mockImplementation((async (url: unknown) => {
    const parsed = new URL(String(url))
    if (parsed.pathname === '/token') return Response.json({ access_token: 'sample', expires_in: 3600 })
    if (parsed.pathname.endsWith('/userinfo'))
      return Response.json({ sub: 'sample-account', email: 'atlas@example.com', email_verified: true })
    if (parsed.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'atlas@example.com' })
    if (parsed.pathname.endsWith('/messages')) {
      queries.push(parsed.searchParams.get('q') ?? '')
      return Response.json({
        messages: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }, { id: '5' }],
      })
    }
    const id = parsed.pathname.split('/').at(-1)
    if (id === '1') {
      // Nested multipart/mixed -> multipart/alternative -> text/plain inbound from correspondent
      return Response.json({
        id: '1',
        threadId: 't1',
        snippet: 'Truncated snippet',
        payload: {
          mimeType: 'multipart/mixed',
          headers: [
            { name: 'From', value: 'Jane Doe <jane@example.com>' },
            { name: 'To', value: 'Atlas <atlas@example.com>' },
            { name: 'Subject', value: 'Launch brief' },
          ],
          parts: [
            {
              mimeType: 'multipart/alternative',
              parts: [
                {
                  mimeType: 'text/plain; charset=UTF-8',
                  body: { data: Buffer.from('Full nested inbound message body.').toString('base64url') },
                },
                {
                  mimeType: 'text/html',
                  body: { data: Buffer.from('<p>HTML</p>').toString('base64url') },
                },
              ],
            },
            { mimeType: 'application/pdf', body: {} },
          ],
        },
      })
    }
    if (id === '2') {
      // Agent's own outbound reply to correspondent (fallback to snippet when no text/plain)
      return Response.json({
        id: '2',
        threadId: 't1',
        snippet: 'Sent reply snippet',
        payload: {
          mimeType: 'text/html',
          headers: [
            { name: 'From', value: 'atlas@example.com' },
            { name: 'To', value: 'jane@example.com' },
            { name: 'Subject', value: 'Re: Launch brief' },
          ],
          body: { data: Buffer.from('<p>Sent reply</p>').toString('base64url') },
        },
      })
    }
    if (id === '3') {
      // Multi-party CC leak involving third party — must be excluded
      return Response.json({
        id: '3',
        threadId: 't1',
        snippet: 'Private third-party thread',
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'From', value: 'atlas@example.com' },
            { name: 'To', value: 'jane@example.com' },
            { name: 'Cc', value: 'confidential@other.example.org' },
          ],
          body: { data: Buffer.from('Secret').toString('base64url') },
        },
      })
    }
    if (id === '5') {
      // Group/undisclosed-recipients header must fail closed on this message without crashing read()
      return Response.json({
        id: '5',
        threadId: 't1',
        snippet: 'Group list',
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'From', value: 'jane@example.com' },
            { name: 'To', value: 'undisclosed-recipients:;' },
          ],
          body: { data: Buffer.from('List').toString('base64url') },
        },
      })
    }
    // Unrelated third-party sender to correspondent — must be excluded
    return Response.json({
      id: '4',
      threadId: 't1',
      snippet: 'Stranger',
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'From', value: 'stranger@other.example.org' },
          { name: 'To', value: 'jane@example.com' },
        ],
        body: { data: Buffer.from('Unrelated').toString('base64url') },
      },
    })
  }) as typeof fetch)
  try {
    const gmail = await session({
      provider: 'gmail',
      client: { clientId: 'example', clientSecret: 'example' },
      refresh: 'sample',
    })
    const messages = await gmail.read({ op: 'read', account: randomUUID(), target: 'jane@example.com' })
    assert({
      given: 'an inbound nested multipart email, a sent reply, a third-party CC email, and a stranger email',
      should:
        'query both from and to, return inbound and outbound with recursive text/plain extraction, and filter out third parties',
      actual: [queries, messages.map((m) => ({ id: m.id, from: m.from, text: m.text }))],
      expected: [
        ['(from:jane@example.com OR to:jane@example.com)'],
        [
          { id: '1', from: 'jane@example.com', text: 'Full nested inbound message body.' },
          { id: '2', from: 'atlas@example.com', text: 'Sent reply snippet' },
        ],
      ],
    })
  } finally {
    mocked.mockRestore()
  }
})

test('Browser form discovery matches submit types, broker chat omits purchasing, and browser_task is gated in agent mode', async () => {
  const spy = spyOn(configLoader, 'readSkyConfigFile').mockReturnValue({
    text: '{}',
    parsed: { agent: { name: 'Atlas', role: 'Press relations' } },
  })
  const dir = await mkdtemp(join(tmpdir(), 'sky-browser-gate-'))
  try {
    const context = CommandContext.test(appConfig)
    const tasks = new CommandService(context)
    const blocked = await new BrowserTaskCommand().run({
      context,
      tasks,
      args: { objective: 'Open example.com', uploadFile: undefined, uploadOrigin: undefined, downloadCheck: undefined },
      rawArgs: { _: [] },
    })

    // Verify web chat createSession omits browser_task in agent mode and retains it in personal mode
    const agentConfig = {
      ...appConfig,
      HEADLESS: true,
      DIR_SKY_LOCAL: join(dir, 'agent-local'),
      DIR_STATE: join(dir, 'state'),
      DIR_STATE_AI_CHATS: join(dir, 'chats'),
      DIR_USER_DATA: join(dir, 'data'),
      DIR_BASE: join(dir, 'notes'),
      DIR_TIME: join(dir, 'notes', 'time'),
      DIR_AI_MEMORY: join(dir, 'notes', 'ai', 'memory'),
      FILE_AI_FILE_GRANTS: join(dir, 'state', 'grants.json'),
    }
    const stubPlan = {
      plan: null,
      tools: () => ({}),
      begin: async () => {},
      wait: async () => false,
      pause: async () => {},
      nativeSignIn: async <T>(fn: () => Promise<T>) => fn(),
      nativeComputer: async () => ({ success: false, outcome: 'blocked', report: '' }),
      computerReview: async () => false,
      browserRun: async () => {},
      verifiedOutput: () => undefined,
    } as never
    const chatHost = createChatHost(agentConfig, {})
    const hooks = {
      context: { conversation: [] },
      writingDrafts: { list: () => [], link: () => {}, focus: () => undefined },
      legalReview: { id: () => undefined, set: () => {} },
      onExternalFiles: () => {},
      onAttachments: () => {},
      onImages: () => {},
      onReadDocuments: () => {},
      onCreatedDocuments: () => {},
      attachmentReads: () => [],
    }
    const agentSession = await chatHost.createSession(
      'chat-agent',
      () => {},
      {},
      async () => ({ approved: false, reason: '' }),
      undefined,
      () => [],
      stubPlan,
    )
    const agentTools = await (
      agentSession as unknown as {
        opts: { tools: (h: unknown) => Promise<{ tools: Record<string, unknown> }> }
      }
    ).opts.tools(hooks)
    spy.mockReturnValue({ text: '{}', parsed: {} })
    const personalSession = await chatHost.createSession(
      'chat-personal',
      () => {},
      {},
      async () => ({ approved: false, reason: '' }),
      undefined,
      () => [],
      stubPlan,
    )
    const personalTools = await (
      personalSession as unknown as {
        opts: { tools: (h: unknown) => Promise<{ tools: Record<string, unknown> }> }
      }
    ).opts.tools(hooks)

    assert({
      given: 'host browser form inputs, broker chat instructions, and browser_task in agent vs personal mode',
      should:
        'discover email/url/search inputs, keep purchasing out of broker/chat.ts, and gate browser_task only in agent mode',
      actual: {
        discoverable: ['text', 'email', 'url', 'search'].map((t) => isDiscoverableFormField('input', t)),
        textarea: isDiscoverableFormField('textarea'),
        rejectedInputs: ['password', 'hidden', 'file', 'checkbox'].map((t) => isDiscoverableFormField('input', t)),
        chatHasPurchasing: chatBrokerInstructions.includes('purchasing.'),
        cmdStatus: blocked.status,
        cmdOutcome: (blocked.data as { outcome?: string })?.outcome,
        cmdMessage: blocked.message === AGENT_BROWSER_TASK_BLOCKED,
        cmdMentionsAlternatives:
          blocked.message?.includes('read_public_page') && blocked.message?.includes('agent_broker'),
        agentHasBrowserTask: 'browser_task' in agentTools.tools,
        personalHasBrowserTask: 'browser_task' in personalTools.tools,
      },
      expected: {
        discoverable: [true, true, true, true],
        textarea: true,
        rejectedInputs: [false, false, false, false],
        chatHasPurchasing: false,
        cmdStatus: 'fail',
        cmdOutcome: 'blocked',
        cmdMessage: true,
        cmdMentionsAlternatives: true,
        agentHasBrowserTask: false,
        personalHasBrowserTask: true,
      },
    })
  } finally {
    spy.mockRestore()
    await rm(dir, { recursive: true, force: true })
  }
})

test('guest.sh installs ripgrep and fd-find with fd symlink, hardens permissions, and passes bash syntax check', async () => {
  const scriptPath = new URL('../guest.sh', import.meta.url).pathname
  const script = await readFile(scriptPath, 'utf8')
  const syntax = await runExecutable('/bin/bash', ['-n', scriptPath])
  assert({
    given: 'the Ubuntu guest setup script',
    should: 'install ripgrep and fd-find with fd symlink, lock down /home/sky and .sky permissions, and pass bash -n',
    actual: {
      validSyntax: syntax.success,
      hasRipgrep: /\bripgrep\b/.test(script),
      hasFdFind: /\bfd-find\b/.test(script),
      hasFdSymlink: script.includes('ln -s /usr/bin/fdfind /usr/local/bin/fd'),
      locksHome: script.includes('chmod 700 "$HOME"'),
      locksSkyDir: script.includes('chmod 700 "$HOME/.sky"'),
      locksConfig: script.includes('chmod 600 "$HOME/.sky/config.jsonc"'),
      setsServiceUmask: script.includes('umask=077'),
      preservesBootFiles: script.includes('/etc/sky-agent.conf') && script.includes('/usr/local/bin/sky-boot'),
    },
    expected: {
      validSyntax: true,
      hasRipgrep: true,
      hasFdFind: true,
      hasFdSymlink: true,
      locksHome: true,
      locksSkyDir: true,
      locksConfig: true,
      setsServiceUmask: true,
      preservesBootFiles: true,
    },
  })
})

test('The guest helper can use an owner-authorized card without a model-facing credential tool', async () => {
  const f = await setup()
  try {
    const { money } = await appCardFixture(f.owner)
    const host = broker(f.host, f.b, f.open, undefined, money)
    const api = appPayments(exampleCard.slug, (action) => host.request(action))
    const { focus, reference, amountMinor, checkoutOrigin } = exampleCard
    const first = await api.requestCard({ focus, reference, amountMinor, checkoutOrigin })
    const fill = { op: 'payments.fill', id: first.id, origin: checkoutOrigin, amountMinor }
    const denied = await host.request(fill)
    await money.cards.decide(f.b, {
      action: 'authorize',
      slug: exampleCard.slug,
      id: first.id,
      focus,
      amountMinor,
      ceilingMinor: 2500,
    })
    const result = await host.request(fill)
    const status = await api.status(first.id)
    assert({
      given: 'a pending request and a private owner decision',
      should: 'block raw model access and early or repeated claims, return fields privately and keep status clean',
      actual: [
        first.status,
        brokerToolAction.safeParse(fill).success,
        denied.ok,
        result.ok,
        'fields' in result,
        (await host.request(fill)).ok,
        status.status,
        JSON.stringify(status).includes('synthetic-'),
      ],
      expected: ['pending', false, false, true, true, false, 'released', false],
    })
  } finally {
    await f.close()
  }
})

test('Only private checkout code for the current VM can read its assigned destination', async () => {
  const f = await setup()
  try {
    const { money, issuer } = await appCardFixture(f.owner)
    const host = broker(f.host, f.b, f.open, undefined, money)
    const stale = broker(f.host, { ...f.b, registration: 'old' }, f.open, undefined, money)
    const api = appPayments(exampleCard.slug, (action) => host.request(action))
    const { checkoutOrigin } = exampleCard
    const request = { op: 'payments.shippingDetails', checkoutOrigin }
    const fields = {
      recipientLine: 'Jane Doe',
      line1: '123 Example Street',
      line2: 'Suite 7',
      locality: 'Sample City',
      region: 'WA',
      postalCode: '00001',
      country: 'US',
      email: 'orders@example.org',
      phone: '5550101',
    }
    const address = await money.saveDeliveryAddress({
      ...fields,
      personName: 'Jane Doe',
      label: 'Desk',
      preferred: true,
      deliveryNotes: 'Private gate instructions',
    })
    const unassigned = await host.request(request)
    await money.saveAgentGrant(f.b.key, { defaultAddressId: address.id, allowedSellerDomains: ['shop.example.org'] })
    assert({
      given: 'a preferred address, then an assigned address and a permitted shop',
      should:
        'return only checkout fields privately before payment, without accepting address selectors or stale registrations',
      actual: [
        unassigned.ok,
        brokerToolAction.safeParse(request).success,
        (await host.request({ ...request, addressId: address.id })).ok,
        (await stale.request(request)).ok,
        (await host.request({ ...request, checkoutOrigin: 'https://other.example.org' })).ok,
        await api.shippingDetails({ checkoutOrigin }),
        await money.read((s) => s.agentCards.length),
        issuer.requests.length,
      ],
      expected: [false, false, false, false, false, fields, 0, 0],
    })
    await money.saveAgentGrant(f.b.key, { paused: true })
    const history = await recent(f.local)
    const serialized = JSON.stringify(history)
    assert({
      given: 'a successful lookup followed by an access pause',
      should: 'audit the merchant without the address and recheck permission on the next call',
      actual: [
        history.some((e) => e.target === checkoutOrigin && e.detail.includes('shipping')),
        [fields.line1, fields.email, fields.phone, address.id, address.deliveryNotes!].some((v) =>
          serialized.includes(v),
        ),
        (await host.request(request)).ok,
      ],
      expected: [true, false, false],
    })
  } finally {
    await f.close()
  }
})
