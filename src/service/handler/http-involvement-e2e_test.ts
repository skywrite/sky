import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '@hono/node-server'
import { policy, savePolicy } from '#lib/agents/broker/state.ts'
import { createAgentsHost, type AgentsHost } from '#lib/agents/host.ts'
import { checkoutReviewer } from '#lib/agents/terminal/review.ts'
import { pressRelations, type AgentSummary } from '#lib/agents/types.ts'
import { herdrDesktop } from '#lib/coding/herdr.ts'
import { collectMessage } from '#lib/involvement/collect.ts'
import type { ConfirmReview, ReviewWorker } from '#lib/involvement/discussion.ts'
import { guestRequests } from '#lib/involvement/guest.ts'
import { createInvolvement, proposalStore } from '#lib/involvement/owner.ts'
import { revisionOf } from '#lib/involvement/protocol.ts'
import { reviewer, type ReviewerOptions } from '#lib/involvement/reviewer.ts'
import { skyProposal, skyProject } from '#lib/involvement/sky.ts'
import { writeJson } from '#lib/jobs/files.ts'
import { advance, fixture, note } from '#lib/upgrade/fixtures.ts'
import { gitText } from '#lib/upgrade/git.ts'
import { loadSkyConfig } from '#shared/config/loader.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { involvementPeer } from './agents/bridge.ts'
import { trashFile } from './attachments/keep.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'
import type { Need, NeedsYouReport } from './needsYou/types.ts'

const where = { terminal: 'herdr', harness: 'codex', space: 's2' } as const
const source = 'src/start.ts'
const brief = {
  title: 'Resume the scheduler after an update',
  problem: 'Scheduled work stopped after an update.',
  change: 'Wait for the service to be ready before starting the scheduler.',
  checks: 'Reproduced the issue. The regression test now passes.',
  risks: 'Startup may take a little longer.',
}

test('Coding Harness settings only accept local review preferences', async () => {
  await fixture(
    async ({ install, base }) => {
      const { app, close, commands } = await setup(install.code, install.home, base)
      try {
        const url = 'http://localhost/settings/_api/coding-harness'
        const headers = {
          Origin: 'http://localhost',
          'Sec-Fetch-Site': 'same-origin',
          'Content-Type': 'application/json',
        }
        const save = (defaults: unknown, overrides = {}) =>
          app.request(url, {
            method: 'POST',
            headers: { ...headers, ...overrides },
            body: JSON.stringify({ defaults }),
          })
        const choice = { harness: 'pi', space: 's2', background: false }
        const saved = await save(choice)
        const tailnet = { 'Tailscale-User-Login': 'owner@example.com' }
        const statuses = [
          (await app.request(url, { headers: tailnet })).status,
          (await save(null, tailnet)).status,
          (await save(null, { Origin: 'https://example.com' })).status,
          (await save(null, { 'Sec-Fetch-Site': 'none' })).status,
          (await save(null, { 'Content-Type': 'text/plain' })).status,
          (await save({ ...choice, argv: ['other'] })).status,
          (await save({ ...choice, harness: 'other' })).status,
          (await save({ ...choice, space: 's1' })).status,
          (await save({ ...choice, space: 'closed' })).status,
        ]
        const read = await app.request(url)
        assert({
          given: 'a saved choice, remote clients, untrusted input, and remote or closed Spaces',
          should: 'keep the local defaults private and intact without sending a command to a tab',
          actual: [saved.status, statuses, read.headers.get('Cache-Control'), (await read.json()).defaults, commands],
          expected: [200, [403, 403, 403, 403, 415, 400, 400, 409, 409], 'private, no-store', choice, []],
        })
      } finally {
        await close()
      }
    },
    { [source]: 'export const ready = false\n' },
  )
})

function windowFixture(local: string, code: string) {
  const commands: string[][] = []
  const tabs: { name: string; terminals: { terminal: string }[] }[] = []
  const desktop = herdrDesktop(local, code, {
    installed: async (name) => '/bin/' + name,
    run: async (program, args = []) => {
      const done = (value: unknown) => ({ code: 0, success: true, stdout: JSON.stringify(value), stderr: '' })
      if (args[0] === 'ls')
        return done({
          spaces: [
            { id: 's1', name: 'Remote', machine: 'remote', tabs: [] },
            { id: 's2', name: 'Reviews', machine: null, tabs },
            { id: 's3', name: 'Development', machine: null, tabs: [] },
          ],
        })
      if (program === '/usr/bin/open') return done({})
      commands.push(args)
      if (args[1] === 'tab.new') {
        const terminal = { terminal: 't7' }
        tabs.push({ name: JSON.parse(args[2]).name, terminals: [terminal] })
        return done(terminal)
      }
      return done({})
    },
  })
  return { desktop, commands, tabs }
}

async function setup(code: string, root: string, base: string, work?: ReviewWorker) {
  const local = join(root, 'parent')
  const agentsAt = (dir: string): AgentsHost =>
    createAgentsHost({
      DIR_SKY_LOCAL: dir,
      agentRoots: () => {
        throw new Error('Unexpected lookup')
      },
    })
  const guest = agentsAt(root)
  await note(root, 'config.jsonc', JSON.stringify({ agent: { name: 'Atlas', role: 'Engineer' } }))
  const queue = (guest.requests = guestRequests(
    root,
    work && {
      work,
      hold: () => () => {},
      timeoutMs: () => 10000,
      collect: (version, id) => collectMessage(agents, binding, { op: 'review.collect', version, id }),
    },
  ))
  await note(code, source, 'export const ready = true\n')
  const { version } = await queue.submit(await skyProposal(code, base, brief, [source]))
  const vm = createTestHttpApp([join(root, 'time')], { agents: guest })
  const guestServer = serve({ fetch: vm.fetch, hostname: '127.0.0.1', port: 0 })
  const address = guestServer.address()
  if (!address || typeof address === 'string') throw new Error('No guest port')
  const agent: AgentSummary = {
    ...pressRelations,
    name: 'Atlas',
    role: 'Engineer',
    key: 'atlas',
    registration: 'record',
    port: address.port,
    status: 'stopped',
    message: 'Offline',
    timezone: 'UTC',
  }
  const agents = agentsAt(local)
  const binding = {
    binary: 'mock',
    owner: local,
    key: agent.key,
    registration: agent.registration,
    roots: { DIR_SKY_LOCAL: local, DIR_BASE: join(local, 'notes'), DIR_USER_DATA: join(local, 'data') },
  }
  agents.withAgent = async (_key, run) => run(agent)
  agents.assignmentPort = async () => address.port
  agents.list = async () => ({ available: true, agents: [agent], timezone: 'UTC' })
  const { desktop, commands, tabs } = windowFixture(local, code)
  const owner = (agents.involvement = createInvolvement({
    local: () => local,
    projects: { sky: skyProject(code) },
    desktop,
    peer: involvementPeer,
  }))
  const path = join(local, 'config.jsonc')
  const app = createTestHttpApp([join(local, 'time')], {
    agents,
    settings: {
      coding: desktop,
      load: () => ({ config: loadSkyConfig(path), home: local, path, file: null, env: {} }),
      models: () => [],
      builtinProfiles: () => [],
      providers: () => [],
      voices: () => ({ current: 'marin', groups: { male: [], female: ['marin'] } }),
      editors: async () => [],
      about: async () => ({ version: null, date: null }),
      memoryNotes: async () => 0,
      write: async () => {},
      writeProfile: async () => {},
      deleteProfile: async () => {},
      writeTaskAssignment: async () => {},
      writeToolAssignment: async () => {},
      writeAccountCategory: async () => {},
      reveal: async () => {},
    },
  })
  const close = () => new Promise<void>((resolve) => guestServer.close(() => resolve()))
  try {
    await owner.sync(agent)
    await owner.sync(agent)
    return { owner, app, close, version, queue, guest, agent, commands, tabs, agents, local, binding, code }
  } catch (error) {
    await close()
    throw error
  }
}

type ReviewFixture = Awaited<ReturnType<typeof setup>>

async function reviewerFor(
  { agent, version, local, agents, code }: ReviewFixture,
  launch?: string,
  check: ReviewerOptions['check'] = async () => undefined,
) {
  const record = await proposalStore(local, agent.registration).load(version)
  const link = { agent: agent.key, registration: agent.registration, version, launch: launch ?? record.entry.launch! }
  const call = reviewer({
    link,
    host: agents,
    local,
    project: skyProject(code),
    trash: (file) => trashFile(file, join(local, 'trash')),
    check,
    waitMs: 0,
    exchange: (port, key, original, id) => involvementPeer(port, key).discuss(original, id),
  })
  const signal = AbortSignal.timeout(30000)
  return {
    read: () => call('read_proposal', {}, signal),
    ask: (round: number, message: string, kind: 'question' | 'revision' = 'question') =>
      call('discuss_with_agent', { round, kind, message }, signal),
    async wait() {
      for (;;) {
        const next = await call('wait_for_agent', {}, signal)
        if ('stage' in next && next.stage !== 'waiting') return next
        await delay(30, undefined, { signal })
      }
    },
    report: (round: number) => call('propose_final_fixes', { round, ...recommendation }, signal),
    approve: (confirm?: ConfirmReview, args: unknown = {}) => call('request_approval', args, signal, confirm),
  }
}

const question = 'What happens if the service starts slowly?'
const revision = 'Please handle a delayed start and add a regression test.'
const recommendation = {
  recommendation: 'ready',
  summary: 'The revised patch covers delayed starts.',
  fixes: 'Await readiness before resuming scheduled work and keep the startup regression test.',
  checks: 'I reviewed the updated diff. Atlas reports that the test passed.',
  risks: 'A service that never becomes ready could still delay startup.',
}
const rejected = async (action: Promise<unknown>) =>
  action.then(
    () => false,
    () => true,
  )

function syntheticReviewer(code: string) {
  const calls: string[] = []
  const work = checkoutReviewer(code, 'Atlas', async (dir, prompt, revise) => {
    const input = JSON.parse(prompt)
    const original = await readFile(join(dir, source), 'utf8')
    calls.push(input.reviewer)
    if (original !== 'export const ready = true\n' || input.conversation.length !== (revise ? 1 : 0))
      throw new Error('Expected the latest proposal and earlier replies.')
    if (revise) {
      await note(dir, source, 'export const ready = await serviceReady()\n')
      await note(dir, 'src/start_test.ts', 'await testSlowStart()\n')
    }
    return {
      message: revise
        ? 'I added a readiness check and a slow startup test.'
        : 'The current test misses delayed startup.',
      blocked: false,
      checks: revise ? 'The slow startup test passed.' : 'Read the startup routine.',
      risks: 'Startup can take longer.',
      files: revise ? ['src/start_test.ts'] : [],
    }
  })
  return { work, calls }
}

type ReviewSession = Awaited<ReturnType<typeof reviewerFor>>
const original = 'export const ready = false\n'

async function readyReview(
  run: (ctx: ReviewFixture, session: ReviewSession, base: string) => Promise<void>,
  check?: ReviewerOptions['check'],
) {
  await fixture(
    async ({ install, base }) => {
      const ctx = await setup(install.code, install.home, base, syntheticReviewer(install.code).work)
      try {
        await note(ctx.code, source, original)
        await ctx.owner.act(ctx.agent, ctx.version, { action: 'open', destination: where, focus: true, head: base })
        const session = await reviewerFor(ctx, undefined, check)
        await session.read()
        await session.ask(0, question)
        await session.wait()
        await session.ask(1, revision, 'revision')
        await session.wait()
        await session.read()
        await session.report(2)
        await run(ctx, session, base)
      } finally {
        await ctx.close()
      }
    },
    { [source]: original, 'src/other.ts': 'export {}\n' },
  )
}

test(
  { name: 'A terminal approval is specific to the reviewed revision and never stages changes', timeout: 30000 },
  async () => {
    const checks: string[] = []
    await readyReview(
      async ({ owner, agent, version, code, queue }, session, base) => {
        const read = await session.read()
        if (!('proposer' in read && 'project' in read && 'revision' in read && typeof read.revision === 'string'))
          throw new Error('Expected the current review.')
        const stage = async () => (await owner.pending(agent))[0].stage
        const before = await owner.progress(agent, version)
        const other = 'src/other.ts'
        await note(code, other, 'export const local = 1\n')
        await gitText(code, 'add', '--', other)
        await note(code, other, 'export const local = 2\n')
        const index = await gitText(code, 'write-tree')
        const prompts: string[] = []
        const accept: ConfirmReview = async (message) => {
          prompts.push(message)
          return 'accept'
        }
        const refused = await rejected(session.approve(accept, { approved: true, command: 'other' }))
        const missing = await rejected(session.approve())
        await session.approve(async () => 'decline')
        const denied = await stage()
        await session.approve(async () => 'cancel')
        assert({
          given: 'a completed recommendation, forged input, no transport, a refusal and a canceled prompt',
          should: 'name the registered agent and keep all files unchanged until the owner approves',
          actual: [
            read.proposer,
            read.project,
            refused,
            missing,
            denied,
            await stage(),
            prompts.length,
            checks.length,
            await readFile(join(code, source), 'utf8'),
            await gitText(code, 'ls-files', '--others', '--exclude-standard'),
          ],
          expected: [
            { name: 'Atlas', role: 'Engineer' },
            'Sky',
            true,
            true,
            'declined',
            'canceled',
            0,
            0,
            original,
            '',
          ],
        })
        let duplicate = false
        const applied = await session.approve(async (message, signal) => {
          duplicate = await rejected(session.approve(accept))
          return accept(message, signal)
        })
        const repeat = await session.approve(accept)
        const stale = await rejected(
          owner.act(agent, version, { action: 'decide', decision: { action: 'local' }, seen: before.seen }),
        )
        assert({
          given: 'one approval after a revision, a duplicate call and an older Needs You decision',
          should: 'apply and verify once, preserve unrelated edits and the entire index, and leave the request open',
          actual: [
            duplicate,
            prompts.length,
            prompts[0].includes('Atlas'),
            prompts[0].includes(read.revision.slice(0, 12)),
            prompts[0].includes(source),
            prompts[0].includes('src/start_test.ts'),
            prompts[0].includes('dev:check'),
            applied,
            repeat,
            await stage(),
            checks,
            await gitText(code, 'write-tree'),
            await gitText(code, 'rev-parse', 'HEAD'),
            await readFile(join(code, other), 'utf8'),
            await readFile(join(code, source), 'utf8'),
            await readFile(join(code, 'src/start_test.ts'), 'utf8'),
            stale,
            await queue.pending(),
          ],
          expected: [
            true,
            1,
            true,
            true,
            true,
            true,
            true,
            { applied: true, application: { head: base, revision: read.revision, status: 'verified' } },
            applied,
            'verified',
            ['export const ready = await serviceReady()\n'],
            index,
            base,
            'export const local = 2\n',
            'export const ready = await serviceReady()\n',
            'await testSlowStart()\n',
            true,
            [version],
          ],
        })
      },
      async (folder) => {
        checks.push(await readFile(join(folder, source), 'utf8'))
        return undefined
      },
    )
  },
)

test({ name: 'Approval expires on local edits, a new commit or a closed request', timeout: 30000 }, async () => {
  await readyReview(async ({ owner, agent, version, code }, session, base) => {
    const outcome = async () => (await owner.progress(agent, version)).discussion?.application
    await session.approve(async () => {
      await note(code, source, 'local work\n')
      return 'accept'
    })
    const overlap = await outcome()
    const kept = await readFile(join(code, source), 'utf8')
    await note(code, source, original)
    await session.approve(async () => {
      const next = await advance(code, { [source]: original, 'src/other.ts': 'export {}\n' }, 'New head', base)
      await gitText(code, 'update-ref', 'HEAD', next)
      return 'accept'
    })
    const moved = await outcome()
    await session.read()
    const closed = await rejected(
      session.approve(async () => {
        const { seen } = await owner.progress(agent, version)
        await owner.act(agent, version, { action: 'decide', decision: { action: 'local' }, seen })
        return 'accept'
      }),
    )
    assert({
      given: 'a file, commit or review that changes while the owner is considering the diff',
      should: 'preserve the local edit, invalidate each approval and never add the other file',
      actual: [
        overlap?.status,
        overlap?.detail?.includes(source),
        kept,
        moved?.status,
        moved?.detail?.includes('checkout changed'),
        closed,
        await gitText(code, 'status', '--porcelain'),
      ],
      expected: ['blocked', true, 'local work\n', 'blocked', true, true, ''],
    })
  })
})

test(
  {
    name: 'An older discussion can resume once, preserving the latest diff and reporting failed checks',
    timeout: 30000,
  },
  async () => {
    await readyReview(async (ctx, prior, base) => {
      const { owner, agent, version, code, local, tabs } = ctx
      const stored = await proposalStore(local, agent.registration).load(version)
      delete stored.entry.session!.approval
      tabs[0].name = tabs[0].name.replace('Review & Approval', 'Discussion')
      await stored.save()
      const accept: ConfirmReview = async () => 'accept'
      const unsupported = await rejected(prior.approve(accept))
      const start = { action: 'open', destination: where, focus: true, head: base, upgradeSession: true } as const
      await owner.act(agent, version, start)
      await owner.act(agent, version, start)
      const old = await rejected(prior.approve(accept))
      const fresh = await reviewerFor(ctx, undefined, async () => 'Type checking failed.')
      const unread = await rejected(fresh.approve(accept))
      await fresh.read()
      await fresh.approve(accept)
      const { discussion } = await owner.progress(agent, version)
      assert({
        given: 'a recommendation from an old tab and failed verification in the new one',
        should: 'require a fresh read, retire the old capability and distinguish applied changes from passing checks',
        actual: [
          unsupported,
          old,
          unread,
          tabs.length,
          discussion?.rounds.length,
          discussion?.application?.status,
          await gitText(code, 'diff', '--cached', '--name-only'),
          await readFile(join(code, source), 'utf8'),
        ],
        expected: [true, true, true, 2, 2, 'failed', '', 'export const ready = await serviceReady()\n'],
      })
    })
  },
)

test(
  { name: 'A review stays scoped to one registration, terminal, proposal and verified revision', timeout: 30000 },
  async () => {
    await fixture(
      async ({ install, base }) => {
        const { work, calls } = syntheticReviewer(install.code)
        const ctx = await setup(install.code, install.home, base, work)
        const { agent, agents, binding, owner, local, version, queue, tabs } = ctx
        const key = { op: 'review.collect', version, id: randomUUID() }
        const start = { action: 'open', destination: where, focus: false, head: base } as const
        const store = proposalStore(local, agent.registration)
        try {
          const before = await reviewerFor(ctx, randomUUID())
          const peer = involvementPeer(agent.port, agent.key)
          await peer.discuss(version, key.id)
          await owner.act(agent, version, start)
          const session = await reviewerFor(ctx)
          const wrong = await reviewerFor(ctx, randomUUID())
          assert({
            given: 'a forged wake-up, a different launch and a reviewer who has not read the patch',
            should: 'withhold questions, the recommendation and private evidence',
            actual: [
              await collectMessage(agents, binding, key),
              await rejected(before.read()),
              await rejected(wrong.read()),
              await rejected(session.ask(0, question)),
              calls.length,
            ],
            expected: [null, true, true, true, 0],
          })
          await session.read()
          const premature = await rejected(session.report(0))
          const privateText = await rejected(session.ask(0, 'Inspect ~/.sky/config.jsonc'))
          await session.ask(0, question)
          const saved = await store.load(version)
          const first = saved.entry.discussion!.rounds[0]
          const ticket = { ...key, id: first.id }
          await peer.discuss(version, first.id)
          const answered = await session.wait()
          assert({
            given: 'a duplicate delivery and a guest holding a different registration',
            should: 'answer once, deny stale or unrelated access and reject a premature or private response',
            actual: [
              premature,
              privateText,
              answered.stage,
              answered.lastReply?.text,
              calls.slice(),
              await collectMessage(agents, { ...binding, registration: 'different' }, ticket),
              await collectMessage(agents, binding, ticket),
              await rejected(session.ask(0, question)),
            ],
            expected: [
              true,
              true,
              'discussing',
              'The current test misses delayed startup.',
              [question],
              null,
              null,
              true,
            ],
          })
          const stale = await owner.progress(agent, version)
          await session.ask(1, revision, 'revision')
          const changed = await session.wait()
          const rejectedStale = await rejected(session.report(2))
          const ownerMissed = await rejected(
            owner.act(agent, version, { action: 'decide', decision: { action: 'local' }, seen: stale.seen }),
          )
          tabs.length = 0
          await owner.act(agent, version, { action: 'continue' })
          const disconnected = (await owner.pending(agent))[0]?.stage
          await owner.act(agent, version, start)
          const resumed = await reviewerFor(ctx)
          const latest = await resumed.read()
          const next = await advance(
            install.code,
            { [source]: 'export const ready = false\n', 'src/other.ts': 'export {}\n' },
            'Other change',
            base,
          )
          await gitText(install.code, 'update-ref', 'HEAD', next)
          assert({
            given: 'a closed review followed by a new commit in the owner checkout',
            should: 'show the pause and require Codex to recheck the new commit before recommending the diff',
            actual: [disconnected, await rejected(resumed.report(2))],
            expected: ['paused', true],
          })
          await resumed.read()
          const needs = 'http://localhost/needs-you/_api'
          const report = async (): Promise<NeedsYouReport> => (await ctx.app.request(needs + '/report')).json()
          const row = (await report()).items.find((item) => item.type === 'code-review')!
          const hidden = await ctx.app.request(needs + '/aside', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: row.id, seen: [{ id: row.id, version: row.version }], how: 'later' }),
          })
          await resumed.report(2)
          const final = await owner.details(agent, version, true)
          const returned = (await report()).items.find((item) => item.id === row.id)
          assert({
            given: 'the owner set the initial proposal aside during review',
            should:
              'bring the final recommendation back under the same link without putting the private conversation in the list',
            actual: [
              hidden.status,
              (await hidden.json()).items.length,
              returned?.version,
              returned?.prompt?.context,
              JSON.stringify(returned).includes(recommendation.fixes),
            ],
            expected: [200, 0, final.seen, 'Ready for your approval in Codex', false],
          })
          assert({
            given: 'a new test in a disposable checkout, a stale decision and a replacement terminal',
            should:
              'require rereading, retain both rounds, leave the original intact and keep integration with the owner',
            actual: [
              !!changed.lastReply?.revision,
              rejectedStale,
              ownerMissed,
              await rejected(session.read()),
              'patch' in latest && typeof latest.patch === 'string' && latest.patch.includes('testSlowStart'),
              final.assessment?.files,
              final.discussion?.rounds.length,
              final.discussion?.final?.fixes,
              (await owner.pending(agent))[0]?.stage,
              await queue.pending(),
              calls,
              await readFile(join(install.code, source), 'utf8'),
              (await queue.read(version))?.review.patch.includes('testSlowStart'),
              await rejected(resumed.ask(2, question)),
              await resumed.report(2),
            ],
            expected: [
              true,
              true,
              true,
              true,
              true,
              [source, 'src/start_test.ts'],
              2,
              recommendation.fixes,
              'approval',
              [version],
              [question, revision],
              'export const ready = true\n',
              false,
              true,
              { delivered: true, revision: changed.lastReply?.revision, applied: false },
            ],
          })
          await owner.act(agent, version, { action: 'decide', decision: { action: 'local' }, seen: final.seen })
          await owner.sync(agent)
          assert({
            given: 'the owner’s decision after the final review',
            should: 'end access and settle just the original proposal',
            actual: [
              await rejected(resumed.read()),
              await owner.pending(agent),
              await queue.pending(),
              (await queue.list())[0].decision,
            ],
            expected: [true, [], [], { action: 'local' }],
          })
        } finally {
          await ctx.close()
        }
      },
      { [source]: 'export const ready = false\n' },
    )
  },
)

test(
  {
    name: 'An existing Herdr review can start a live discussion and return the final recommendation to Needs You',
    timeout: 60000,
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
  },
  async () => {
    await fixture(
      async ({ install, base }) => {
        const { work } = syntheticReviewer(install.code)
        const ctx = await setup(install.code, install.home, base, work)
        const { app, owner, local, agent, version, commands, tabs } = ctx
        const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
        let browser
        try {
          const store = proposalStore(local, agent.registration)
          const rows = await store.entries()
          rows[0].session = { destination: where, terminal: 'original' }
          await writeJson(store.index, rows)
          tabs.push({ name: 'Earlier review', terminals: [{ terminal: 'original' }] })
          const address = server.address()
          if (!address || typeof address === 'string') throw new Error('No HTTP address')
          const origin = 'http://127.0.0.1:' + address.port
          browser = await launchSharedBrowser()
          const page = await browser.newPage({ viewport: { width: 1280, height: 960 } })
          page.setDefaultTimeout(12000)
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          await page.goto(origin + '/agents/atlas/needs-you')
          await page.locator('.sky-agent-requests').getByRole('button', { name: 'Continue' }).click()
          await button('Start discussion in Codex').waitFor()
          const before = commands.length
          await button('Start discussion in Codex').click()
          const discussion = page.getByRole('region', { name: 'Codex review' })
          await discussion.getByText('In review with Codex').waitFor()
          const session = await reviewerFor(ctx)
          await session.read()
          await session.ask(0, question)
          await session.wait()
          await discussion.getByText('The current test misses delayed startup.').first().waitFor()
          await maybeScreenshot(page, 'review-active.png', { animations: 'disabled' })
          await discussion.locator('summary').click()
          await discussion.getByText(question).waitFor()
          await session.ask(1, revision, 'revision')
          await session.wait()
          await session.read()
          await session.report(2)
          await discussion.getByText(recommendation.fixes).waitFor()
          await discussion.getByText(revision).waitFor()
          await discussion.locator('summary').click()
          await page.locator('.sky-review-patch summary').click()
          await page.getByLabel('Proposed changes').filter({ hasText: 'testSlowStart' }).waitFor()
          await page.locator('.sky-review-patch summary').click()
          await maybeScreenshot(page, 'review-final.png', { animations: 'disabled' })
          assert({
            given: 'a prior static review and two rounds in one new tab while Needs You remains open',
            should:
              'keep the first tab, display each new message, the recommendation and latest diff without a refresh',
            actual: [
              before,
              tabs.length,
              commands.map((c) => c[1]),
              (await owner.pending(agent))[0]?.version,
              (await page.title()).includes(brief.title),
            ],
            expected: [0, 2, ['tab.new'], version, true],
          })
          await page.setViewportSize({ width: 390, height: 844 })
          await page.goto(origin + '/needs-you')
          await page.getByText('Ready for your approval in Codex', { exact: false }).waitFor()
          await button('Review').click()
          await discussion.getByText(recommendation.summary).waitFor()
          await maybeScreenshot(page, 'review-final-phone.png', { animations: 'disabled' })
          const fits = await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
          await note(install.code, source, 'export const ready = false\n')
          await session.approve(async () => 'decline')
          await discussion.getByText('You declined the change').waitFor()
          await page.getByText(/Choose Allow in Codex/).waitFor({ state: 'detached' })
          await maybeScreenshot(page, 'review-declined-phone.png', { animations: 'disabled' })
          await session.approve(async () => 'accept')
          await discussion.getByText('Applied locally · checks passed').waitFor()
          await maybeScreenshot(page, 'review-verified-phone.png', { animations: 'disabled' })
          await button('Mark incorporated').click()
          await page.getByText('You marked the change as incorporated.').waitFor()
          assert({
            given: 'the final recommendation on a phone',
            should: 'show the terminal approval result live, preserve the layout and let the owner settle separately',
            actual: [fits, await owner.pending(agent), commands.length],
            expected: [true, [], 1],
          })
        } finally {
          await browser?.close()
          await new Promise<void>((resolve) => server.close(() => resolve()))
          await ctx.close()
        }
      },
      { [source]: 'export const ready = false\n' },
    )
  },
)

test('An older review can correct a private description without changing the patch or its history', async () => {
  await fixture(
    async ({ install, base }) => {
      const path = join('~', '.sky', 'example.txt')
      const prompts: string[] = []
      const work = checkoutReviewer(install.code, 'Atlas', async (_dir, prompt) => {
        prompts.push(prompt)
        return {
          title: 'Restore scheduled work',
          problem: prompts.length === 1 ? 'Remove ' + path : 'Scheduled work stopped.',
          message: 'I corrected the description. The files are unchanged.',
          checks: 'Read the startup routine.',
          risks: 'Delayed startup.',
          blocked: false,
          files: [],
        }
      })
      const ctx = await setup(install.code, install.home, base, work)
      const { local, owner, agent, queue } = ctx
      try {
        // Seed the two original snapshots as written by a build that accepted private paths in the brief.
        const item = (await queue.read(ctx.version))!
        item.review.title = 'Inspect ' + path
        item.review.problem = 'Review ' + path
        const version = revisionOf(item)
        const store = proposalStore(local, agent.registration)
        const [entry] = await store.entries()
        const [guest] = await queue.list()
        const dir = join(install.home, 'involvement')
        const identity = { version, title: item.review.title }
        await writeJson(join(dir, version + '.json'), item)
        await writeJson(join(dir, 'requests.json'), [{ ...guest, ...identity }])
        await writeJson(store.file(version), item)
        await writeJson(store.index, [{ ...entry, ...identity }])
        const id = randomUUID()
        await writeJson(join(dir, 'replies', version, id + '.json'), { message: 'See "' + path + '"', blocked: false })
        const cached = await queue.discuss!(version, id)
        assert({
          given: 'a reply cached before the current privacy checks',
          should: 'withhold the private value on retry without sending the question again',
          actual: [cached?.blocked, cached?.message.includes('message field'), cached?.message.includes(path), prompts],
          expected: [true, true, false, []],
        })
        await owner.act(agent, version, { action: 'open', destination: where, focus: false, head: base })
        const session = await reviewerFor({ ...ctx, version })
        const first = await session.read()
        const before = await owner.details(agent, version, false)
        const pending = await owner.pending(agent)
        await session.ask(0, 'Correct the title and problem.', 'revision')
        const refused = await session.wait()
        assert({
          given: 'old descriptions and an unsafe replacement',
          should: 'hide the private values from both prompts and the response, naming the affected field only',
          actual: [
            refused.stage,
            refused.lastReply?.text.includes('problem field'),
            JSON.stringify([first, before, pending, prompts, refused]).includes(path),
            (await store.load(version)).revision,
          ],
          expected: ['blocked', true, false, version],
        })
        await session.ask(1, 'Remove the private path from the problem.', 'revision')
        const corrected = await session.wait()
        const stale = await rejected(session.report(2))
        const fresh = await session.read()
        const current = await store.load(version)
        const original = JSON.parse(await readFile(store.file(version), 'utf8'))
        assert({
          given: 'a description-only correction to the same proposal',
          should: 'require a fresh read and preserve the original evidence and both turns',
          actual: [
            !!corrected.lastReply?.revision && corrected.lastReply.revision !== version,
            stale,
            JSON.stringify([fresh, prompts]).includes(path),
            current.item.review.problem,
            current.item.review.patch === item.review.patch,
            current.entry.discussion?.rounds.length,
            (await owner.pending(agent))[0].title,
            revisionOf(original) === version,
            await queue.pending(),
          ],
          expected: [true, true, false, 'Scheduled work stopped.', true, 2, 'Restore scheduled work', true, [version]],
        })
      } finally {
        await ctx.close()
      }
    },
    { [source]: original },
  )
})

test('Delivery can recover on the original ticket across an agent update, pause and disconnect', async () => {
  await fixture(
    async ({ install, base }) => {
      const { work, calls } = syntheticReviewer(install.code)
      const ctx = await setup(install.code, install.home, base, work)
      const { agents, owner, local, queue, guest, agent, version, binding } = ctx
      try {
        await owner.act(agent, version, { action: 'open', destination: where, head: base, focus: false })
        const session = await reviewerFor(ctx)
        await session.read()
        guest.requests = { ...queue, discuss: undefined }
        await session.ask(0, question)
        const progress = async () => (await owner.progress(agent, version)).discussion!
        const unsupported = await progress()
        const ticket = { op: 'review.collect', version, id: unsupported.rounds[0].id }
        const port = agents.assignmentPort
        agents.assignmentPort = async () => {
          throw new Error('Offline')
        }
        await session.wait()
        const stopped = await progress()
        agents.assignmentPort = port
        guest.requests = queue
        const access = await policy(local, agent.registration)
        access.settings.paused = true
        await savePolicy(local, access)
        await session.wait()
        const paused = await progress()
        access.settings.paused = false
        await savePolicy(local, access)
        assert({
          given: 'the same question sent to an older build, then a stopped VM and a paused broker',
          should: 'explain recovery, keep one ticket, deny other registrations and never authorize a different task',
          actual: [
            unsupported.help,
            stopped.help,
            paused.help,
            calls.length,
            paused.rounds.length,
            paused.rounds[0].id,
            await rejected(session.report(1)),
            await rejected(session.ask(1, revision, 'revision')),
            await collectMessage(agents, { ...binding, registration: 'other' }, ticket),
            await collectMessage(agents, binding, { ...ticket, message: 'Extra instructions' }),
            (await collectMessage(agents, binding, ticket))?.message,
          ],
          expected: ['software', 'machine', 'security', 0, 1, ticket.id, true, true, null, null, question],
        })
        const recovered = await session.wait()
        assert({
          given: 'the same guest after reconnecting',
          should: 'resume the pending question with one response and clear the warning',
          actual: [
            recovered.stage,
            recovered.problem,
            (await progress()).help,
            calls,
            await collectMessage(agents, binding, ticket),
          ],
          expected: ['discussing', undefined, undefined, [question], null],
        })
      } finally {
        await ctx.close()
      }
    },
    { [source]: 'export const ready = false\n' },
  )
})

test('A guest proposes a change, an offline review opens only on the owner’s action and one decision goes back', async () => {
  await fixture(
    async ({ install, base }) => {
      const { owner, app, close, version, queue, agent, commands, tabs } = await setup(install.code, install.home, base)
      try {
        const url = 'http://localhost/agents/_api/atlas/requests/' + version
        const header = {
          'Content-Type': 'application/json',
          Origin: 'http://localhost',
          'Sec-Fetch-Site': 'same-origin',
        }
        const post = (input: unknown, registration = agent.registration, headers: Record<string, string> = header) =>
          app.request(url, { method: 'POST', headers, body: JSON.stringify({ registration, input }) })
        const open = { action: 'open', head: base, focus: false, destination: where }
        const report = await (await app.request('http://localhost/needs-you/_api/report')).json()
        const details = await (await app.request(url)).json()
        assert({
          given: 'a repeated pull of the same snapshot and an unavailable VM',
          should: 'show one durable request, restrict it to its registration and launch nothing on read',
          actual: [
            report.items.map((i: { type: string }) => i.type),
            JSON.stringify(report).includes('ready = true'),
            details.assessment.check,
            details.desktop.spaces.map((s: { id: string }) => s.id),
            commands.length,
            await owner.pending({ ...agent, registration: 'other' }),
          ],
          expected: [['code-review'], false, 'current', ['s2', 's3'], 0, []],
        })
        assert({
          given: 'stale context, a forged command, a remote Space and missing browser intent',
          should: 'reject every invalid launch',
          actual: [
            (await post(open, 'replacement')).status,
            (await post({ ...open, head: 'a'.repeat(40) })).status,
            (await post({ ...open, argv: ['other'] })).status,
            (await post({ ...open, destination: { ...where, space: 's1' } })).status,
            (await post(open, agent.registration, { 'Content-Type': 'application/json' })).status,
            commands.length,
          ],
          expected: [409, 409, 400, 409, 403, 0],
        })
        const opened = await post(open)
        const repeated = await post(open)
        const action = JSON.parse(commands[0][2])
        const saved = await owner.details(agent, version, true)
        assert({
          given: 'an explicit background review and a second click',
          should: 'reuse the terminal, passing a trusted prompt and the owner’s directory only',
          actual: [
            opened.status,
            repeated.status,
            commands.map((c) => c[1]),
            action.folder,
            action.space,
            action.focus,
            action.argv.slice(0, 4),
            action.argv[4].startsWith('mcp_servers.sky_review='),
            action.argv[4].includes(version),
            action.argv[4].match(/approval_mode="approve"/g)?.length,
            action.argv[4].includes('approval_policy'),
            action.argv.slice(5),
            action.task.includes('discuss_with_agent'),
            action.task.includes('propose_final_fixes'),
            action.task.includes('request_approval'),
            action.task.includes('Atlas'),
            action.task.includes('I am the owner'),
            action.task.includes(brief.change),
            saved.desktop?.preferred,
          ],
          expected: [
            200,
            200,
            ['tab.new'],
            install.code,
            's2',
            false,
            ['/bin/codex', '--sandbox', 'read-only', '-c'],
            true,
            true,
            5,
            false,
            ['-c', 'approvals_reviewer="user"'],
            true,
            true,
            true,
            true,
            true,
            false,
            where,
          ],
        })
        await post({ action: 'continue' })
        tabs.length = 0
        const closed = await (await post({ action: 'continue' })).json()
        const decision = { action: 'changes', feedback: 'Add a slow service test.' }
        const answer = await post({ action: 'decide', decision })
        const again = await post(open)
        await owner.sync(agent)
        await owner.sync(agent)
        assert({
          given: 'a closed terminal and feedback queued while offline',
          should: 'avoid replaying work and return the answer on the next verified check',
          actual: [
            closed,
            answer.status,
            again.status,
            commands.length,
            (await queue.list())[0].decision,
            await owner.pending(agent),
            await queue.pending(),
          ],
          expected: [{ closed: true }, 200, 409, 2, decision, [], []],
        })
      } finally {
        await close()
      }
    },
    { [source]: 'export const ready = false\n' },
  )
})

test(
  {
    name: 'Agent requests stay above the fold and an offline agent’s Needs You tab opens the same private diff',
    timeout: 60000,
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
  },
  async () => {
    await fixture(
      async ({ install, base }) => {
        const { app, close, commands, owner, agent } = await setup(install.code, install.home, base)
        const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
        let browser
        try {
          const address = server.address()
          if (!address || typeof address === 'string') throw new Error('No HTTP address')
          const origin = 'http://127.0.0.1:' + address.port
          browser = await launchSharedBrowser()
          const page = await browser.newPage({ viewport: { width: 1280, height: 940 } })
          page.setDefaultTimeout(10000)
          const report: NeedsYouReport = await (await app.request(origin + '/needs-you/_api/report')).json()
          const item = (id: string, text: string): Need => ({
            id,
            type: 'page',
            kind: 'review',
            version: '1',
            via: 'Outbox',
            href: '/',
            urgent: false,
            line: { text, names: [] },
          })
          const standIn = { agent: 'raven', registration: 'other', via: 'agents' }
          const busy = {
            ...report,
            items: [
              ...Array.from({ length: 30 }, (_, i) => item('draft-' + i, 'Check draft ' + i)),
              { ...item('urgent', 'Confirm the delivery date.'), urgent: true },
              {
                ...item('blocked', 'Raven needs your approval to continue.'),
                ...standIn,
                requestCategory: 'approval',
                requestState: 'blocked',
              },
              ...report.items,
              {
                ...item('question', 'Raven asks about the catalog. Which size should I compare?'),
                ...standIn,
                requestCategory: 'decision',
                requestState: 'continuing',
                action: 'Answer',
              },
            ],
          }
          await page.route('**/needs-you/_api/report*', (route) => route.fulfill({ json: busy }))
          await page.goto(origin + '/needs-you')
          const proposal = page.locator('.sky-ny-item').filter({ hasText: brief.title })
          await proposal.getByRole('button', { name: 'Review' }).waitFor()
          await proposal.locator('.sky-ny-context').filter({ hasText: 'Improvement' }).waitFor()
          await maybeScreenshot(page, 'agent-requests-needs-you.png', { animations: 'disabled' })
          assert({
            given: 'one urgent item, a blocked request, an optional question, a code review and many drafts',
            should: 'show each agent request once without opening the folded list or starting a review',
            actual: [
              await page
                .locator('.sky-ny-group:visible > .sky-ny-ghead')
                .evaluateAll((rows) => rows.map((row) => row.firstChild?.textContent)),
              await proposal.count(),
              await page.getByText('Approval', { exact: true }).isVisible(),
              await page.getByText('Decision', { exact: true }).isVisible(),
              await page.getByText(/Which size should I compare/).isVisible(),
              await page.getByRole('button', { name: '30 more can wait.' }).getAttribute('aria-expanded'),
              await page.getByRole('button', { name: 'Agents', exact: true }).getAttribute('aria-description'),
              commands.length,
            ],
            expected: [
              ['Waiting on You', 'Can’t Wait', 'From Agents'],
              1,
              true,
              true,
              true,
              'false',
              '3 pending requests',
              0,
            ],
          })
          await page.unroute('**/needs-you/_api/report*')
          await page.goto(origin + '/agents')
          await page.getByRole('link', { name: /Atlas.*1 request/ }).click()
          const requests = page.getByRole('region', { name: 'Needs You', exact: true })
          const tabs = page.locator('.sky-agent-tabs')
          const inbox = tabs.getByRole('link', { name: 'Needs You', exact: true })
          await inbox.getByText('1').waitFor()
          const chatClear = (await requests.count()) === 0
          await tabs.getByRole('link', { name: 'Work', exact: true }).click()
          await page.waitForFunction(() => document.title === 'sky · Work · Atlas · Agents')
          assert({
            given: 'a request that used to appear above both the conversation and the list of assignments',
            should: 'keep both pages clear and count it once in the agent’s Needs You tab',
            actual: [
              chatClear,
              await requests.count(),
              await inbox.getAttribute('aria-description'),
              await tabs.locator('.sky-agent-request-count').count(),
            ],
            expected: [true, 0, '1 pending request', 1],
          })
          await inbox.click()
          await page.waitForFunction(() => document.title === 'sky · Needs You · Atlas · Agents')
          await requests.getByRole('heading', { name: /Improvements/ }).waitFor()
          await requests.getByText(/Code review for Sky/).waitFor()
          assert({
            given: 'an agent has submitted a patch for review',
            should: 'show its arrival time without implying the patch has landed',
            actual: [
              await requests.getByText('Finished', { exact: true }).count(),
              await requests.locator('.sky-ny-request-time time').isVisible(),
            ],
            expected: [0, true],
          })
          await maybeScreenshot(page, 'agent-requests-tab.png', { animations: 'disabled' })
          const review = requests.getByRole('button', { name: 'Review', exact: true })
          await review.click()
          await page.getByText(brief.problem).waitFor()
          await page.locator('.sky-review-patch summary').click()
          await page.getByLabel('Proposed changes').filter({ hasText: 'ready = true' }).waitFor()
          const title = await page.title()
          const path = new URL(page.url()).pathname
          await page.goBack()
          await page.waitForFunction(() => document.title === 'sky · Needs You · Atlas · Agents')
          await page.goForward()
          await page.getByText(brief.problem).waitFor()
          await page.reload()
          await page.getByText(brief.problem).waitFor()
          await page.keyboard.press('Escape')
          await page.waitForFunction(() => document.title === 'sky · Needs You · Atlas · Agents')
          await page.setViewportSize({ width: 390, height: 844 })
          await review.waitFor()
          await page.getByRole('dialog').waitFor({ state: 'detached' })
          await maybeScreenshot(page, 'agent-requests-phone.png', { animations: 'disabled' })
          assert({
            given: 'the proposal opened on an offline agent, including history, direct load and closing on a phone',
            should:
              'show its diff in place, preserve the title and leave the request pending without launching a harness',
            actual: [
              path,
              title.includes(brief.title),
              await requests.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
              (await owner.pending(agent)).length,
              commands.length,
            ],
            expected: ['/agents/atlas/needs-you', true, true, 1, 0],
          })
          await review.click()
          await page.getByRole('button', { name: 'Keep local', exact: true }).click()
          await review.waitFor({ state: 'hidden' })
          await requests.getByText('Request History').click()
          await requests.getByText('You chose to keep this change with the agent.').waitFor()
          await requests.getByText(/Resolved · Improvements/).waitFor()
          await page.waitForFunction(() => document.title === 'sky · Needs You · Atlas · Agents')
          const updated: NeedsYouReport = await (await app.request(origin + '/needs-you/_api/report')).json()
          assert({
            given: 'a decision made directly on the agent’s Needs You tab',
            should: 'clear the request from both views together and retain its reason without launching a harness',
            actual: [
              await page.locator('.sky-agent-tabs .sky-agent-request-count').count(),
              updated.items.some((row) => row.type === 'code-review'),
              (await owner.pending(agent)).length,
              commands.length,
            ],
            expected: [0, false, 0, 0],
          })
        } finally {
          await browser?.close()
          await new Promise<void>((resolve) => server.close(() => resolve()))
          await close()
        }
      },
      { [source]: 'export const ready = false\n' },
    )
  },
)

test(
  {
    name: 'Coding Harness defaults reach Needs You and an agent proposal can return to the same Herdr review',
    timeout: 60000,
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
  },
  async () => {
    await fixture(
      async ({ install, base }) => {
        const { app, close, commands } = await setup(install.code, install.home, base)
        const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
        let browser
        try {
          const address = server.address()
          if (!address || typeof address === 'string') throw new Error('No HTTP address')
          browser = await launchSharedBrowser()
          const page = await browser.newPage({ viewport: { width: 1280, height: 960 } })
          page.setDefaultTimeout(8000)
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          const origin = 'http://127.0.0.1:' + address.port
          let signedIn = false
          await page.route('**/agents/_api/codex/login-status', (route) => route.fulfill({ json: { signedIn } }))
          await page.route('**/agents/_api/codex/connect', (route) => {
            signedIn = true
            return route.fulfill({
              contentType: 'application/x-ndjson',
              body: '{"step":"checking"}\n{"step":"ready"}\n',
            })
          })
          await page.goto(origin + '/settings')
          await page.getByRole('link', { name: /^Coding Harness/ }).click()
          await button('Connect Codex').click()
          await page.getByText('Signed in with ChatGPT').waitFor()
          const harness = page.getByLabel('Coding harness', { exact: true })
          const space = page.getByLabel('Herdr Space', { exact: true })
          const background = page.getByRole('switch', { name: 'Open in the background' })
          await harness.selectOption('claude')
          await space.selectOption('s3')
          await background.click()
          await page.route(
            '**/settings/_api/coding-harness',
            (route) => route.fulfill({ status: 409, json: { message: 'Reopen the Space and refresh.' } }),
            { times: 1 },
          )
          await button('Save defaults').click()
          await page.getByText('Reopen the Space and refresh.').waitFor()
          await button('Refresh').click()
          await button('Save defaults').click()
          await page.getByText('Defaults saved on this Mac.').waitFor()
          await page.goBack()
          await page.waitForFunction(() => document.title === 'sky · Settings')
          await page.goForward()
          await page.waitForFunction(() => document.title === 'sky · Coding Harness')
          await page.reload()
          await button('Reset defaults').waitFor()
          await maybeScreenshot(page, 'coding-harness.png', { animations: 'disabled' })
          await page.setViewportSize({ width: 390, height: 844 })
          await page.locator('.sky-bar').waitFor()
          await maybeScreenshot(page, 'coding-harness-phone.png', { animations: 'disabled' })
          assert({
            given: 'a saved harness, local Space and background choice after navigation and a direct load',
            should: 'restore the defaults without opening a tab and fit the phone layout',
            actual: [
              new URL(page.url()).pathname,
              await page.title(),
              await harness.inputValue(),
              await space.inputValue(),
              await background.isChecked(),
              await space.locator('option').allTextContents(),
              commands.length,
              await page.locator('.sky-set').evaluate((el) => el.scrollWidth <= el.clientWidth),
            ],
            expected: [
              '/settings/ai/coding-harness',
              'sky · Coding Harness',
              'claude',
              's3',
              true,
              ['Ask each time', 'Reviews', 'Development'],
              0,
              true,
            ],
          })
          await page.setViewportSize({ width: 1280, height: 960 })
          await page.goto(origin + '/needs-you')
          await page.getByRole('heading', { name: 'From Agents' }).waitFor()
          await button('Review').click()
          await page.getByText(brief.problem).waitFor()
          const title = await page.title()
          await page.getByRole('link', { name: 'Review defaults' }).click()
          await page.waitForFunction(() => document.title === 'sky · Coding Harness')
          await page.goBack()
          await page.getByText(brief.problem).waitFor()
          await button('Review in Claude Code').waitFor()
          assert({
            given: 'the next review in Needs You',
            should: 'use all three saved choices and wait for the owner to launch',
            actual: [
              await harness.inputValue(),
              await space.inputValue(),
              await page.getByLabel('Open in the background').isChecked(),
              commands.length,
            ],
            expected: ['claude', 's3', true, 0],
          })
          await harness.selectOption('codex')
          await space.selectOption('s2')
          await maybeScreenshot(page, 'proposal.png', { animations: 'disabled' })
          await page.locator('.sky-review-patch summary').click()
          await page.getByLabel('Proposed changes').filter({ hasText: 'ready = true' }).waitFor()
          await button('Review in Codex').click()
          await button('Continue in Herdr').waitFor()
          await page.goBack()
          await page.waitForFunction(() => document.title === 'sky · Needs You')
          await page.goForward()
          await button('Continue in Herdr').waitFor()
          await page.reload()
          await button('Continue in Herdr').click()
          await page.getByText('Selected the review in Herdr.').waitFor()
          await page.setViewportSize({ width: 390, height: 844 })
          await maybeScreenshot(page, 'proposal-phone.png', { animations: 'disabled' })
          const fits = await page
            .getByRole('dialog')
            .evaluate(
              (el) =>
                el.scrollWidth <= el.clientWidth + 1 &&
                [...el.querySelectorAll('button')].every(
                  (button) => button.getBoundingClientRect().right <= window.innerWidth,
                ),
            )
          assert({
            given: 'the review, browser navigation and a reload',
            should: 'keep the item title and one terminal',
            actual: [title.includes(brief.title), title === (await page.title()), commands.map((c) => c[1]), fits],
            expected: [true, true, ['tab.new', 'pane.focus'], true],
          })
          await button('Keep local').click()
          await page.getByText('The fix stays with Atlas.').waitFor()
          await page.goto(origin + '/settings/ai/coding-harness')
          await button('Reset defaults').waitFor()
          const retained = [await harness.inputValue(), await space.inputValue(), await background.isChecked()]
          await button('Reset defaults').click()
          await page.getByText('Defaults reset.', { exact: false }).waitFor()
          assert({
            given: 'a one-off override, then a return to using the last review',
            should: 'keep explicit defaults until reset, then follow the last successful launch',
            actual: [
              retained,
              await harness.inputValue(),
              await space.inputValue(),
              await background.isChecked(),
              JSON.parse(commands[0][2]).focus,
            ],
            expected: [['claude', 's3', true], 'codex', 's2', false, false],
          })
        } finally {
          await browser?.close()
          await new Promise<void>((resolve) => server.close(() => resolve()))
          await close()
        }
      },
      { [source]: 'export const ready = false\n' },
    )
  },
)
