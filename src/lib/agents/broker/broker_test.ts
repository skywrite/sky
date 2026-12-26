import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMoneyStore } from '#lib/money/store.ts'
import { assignmentActions } from '#lib/workstreams/assignmentActions.ts'
import { moneyRows } from '#service/handler/needsYou/money.ts'
import { assert, test } from '#test'
import { withAssignment } from '../../../test/assignmentTrial.ts'
import { createAgentsHost } from '../host.ts'
import { machine } from '../runtime.ts'
import { beginInstallation, entry, reconcile, record } from '../software/state.ts'
import { delegatedWork, pressRelations, verifiedCompletion } from '../types.ts'
import { activityQuery } from './activity.ts'
import { audit, sample } from './auditor.ts'
import { webDecision } from './browser.ts'
import { deliver } from './delivery.ts'
import { broker } from './dispatch.ts'
import { createBrokerManager } from './manager.ts'
import { beatFile } from './monitor.ts'
import { destination, permits, prelude } from './network.ts'
import { action, ownerCommand, type Account, type Permissions } from './protocol.ts'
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
    const next = await broker(f.host, f.b, f.open).request({ op: 'accounts' })
    assert({
      given: 'a timeout after dispatch and a new process',
      should: 'keep the result uncertain without leaking diagnostics or retrying',
      actual: [attempts, failed.ok, failed.message.includes('private detail'), next.message.includes('limit')],
      expected: [1, false, false, true],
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
      destination('127.0.0.1:0'),
    ],
    expected: [undefined, true, 'example.com', false, true, false, false, false, false, false],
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
      { ...f.b, binary: shim },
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
    const profile = ['Review the catalog.', '### Approvals', delegatedWork, verifiedCompletion].join('\n\n')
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
