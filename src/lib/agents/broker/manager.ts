import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { viewQuery, type ViewQuery } from '#lib/datasets/protocol.ts'
import { readJson } from '#lib/jobs/files.ts'
import { AGENTS_FOLDER } from '#shared/config/roots.ts'
import { AgentError, type AgentsHost } from '../host.ts'
import { defaultSharing, ownerFiles } from '../notebookProtocol.ts'
import { findSmolvm, runningMachine, type Roots } from '../runtime.ts'
import { launchBroker, type Binding } from '../software/connection.ts'
import { connectAccount, forget } from './accounts.ts'
import { activityPage, type ActivityQuery, type ActivityPage } from './activity.ts'
import { audit, auditState } from './auditor.ts'
import { browser, webAddress } from './browser.ts'
import { broker } from './dispatch.ts'
import { beatFile, monitor } from './monitor.ts'
import { destination } from './network.ts'
import type { OwnerCommand, Report, Activity } from './protocol.ts'
import { validTarget } from './providers.ts'
import { approve } from './review.ts'
import { mediated } from './start.ts'
import {
  accountFacts,
  changed,
  directory,
  localOf,
  lockRegistry,
  logEvent,
  now,
  policy,
  recent,
  registry,
  savePolicy,
  visible,
} from './state.ts'

type Config = { DIR_SKY_LOCAL: string; DIR_BASE?: string; DIR_USER_DATA?: string; agentRoots(key: string): Roots }
type Connection = { binding: Binding; channel: ReturnType<typeof launchBroker> }
export function createBrokerManager(
  host: AgentsHost,
  config: Config,
  hold: () => () => void,
  runtime = { findSmolvm, runningMachine, monitor },
) {
  const owner = config.DIR_SKY_LOCAL
  const moneyDir = config.DIR_USER_DATA ? join(config.DIR_USER_DATA, 'money') : undefined
  const active = new Map<string, Connection>()
  const observers = new Map<string, { registration: string; stop: () => void }>()
  const opening = new Map<string, Promise<void>>()
  let stopped = false
  const binding = (key: string, registration: string, binary = ''): Binding => ({
    key,
    registration,
    owner,
    roots: config.agentRoots(key),
    binary,
    ...(moneyDir ? { moneyDir } : {}),
    ownerNotebookDir: config.DIR_BASE,
    ...(config.DIR_BASE &&
      config.DIR_USER_DATA && { datasetRoots: { DIR_BASE: config.DIR_BASE, DIR_USER_DATA: config.DIR_USER_DATA } }),
  })
  function disconnect(key: string) {
    const current = active.get(key)
    active.delete(key)
    observers.get(key)?.stop()
    current?.channel.stop()
  }
  async function open(key: string) {
    const registration = await host.withAgent(key, async (record) => record.registration)
    const existing = active.get(key)
    const observer = observers.get(key)
    if (
      (existing && existing.binding.registration !== registration) ||
      (observer && observer.registration !== registration)
    )
      disconnect(key)
    const binary = await runtime.findSmolvm()
    if (!binary) return
    const b = binding(key, registration, binary)
    const local = localOf(b)
    // The observer uses SmolVM exec independently of the network gateway and
    // guest socket. Keep sampling an existing VM even if either is unavailable.
    if (!(await policy(local, registration)).settings.monitor) observers.get(key)?.stop()
    else if (!observers.has(key))
      await host
        .withAgent(key, async (record) => {
          if (stopped || record.registration !== registration) return
          if (!(await policy(local, registration)).settings.monitor) return
          await runtime.runningMachine({ roots: b.roots, port: record.port })
          const stop = await runtime.monitor(b, () => observers.delete(key))
          observers.set(key, { registration, stop })
        })
        .catch(() => {})
    if (active.has(key)) return
    await host.assignmentPort(key)
    await host.withAgent(key, async (record) => {
      if (stopped || record.registration !== registration) return
      let current = active.get(key)
      if (!current) {
        const channel = launchBroker(
          b,
          hold,
          () => {
            if (active.get(key)?.channel === channel) active.delete(key)
          },
          'broker',
        )
        current = { binding: b, channel }
        active.set(key, current)
      }
    })
  }
  function prepare(key: string) {
    if (stopped) return
    const pending = opening.get(key)
    if (pending) return pending
    const work = open(key)
      .catch(() => {})
      .finally(() => opening.delete(key))
    opening.set(key, work)
    return work
  }
  async function scan() {
    if (stopped || host.identity()) return
    const entries = await readdir(join(owner, AGENTS_FOLDER), { withFileTypes: true }).catch(() => [])
    const registered = new Set(entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name))
    for (const key of [...active.keys(), ...observers.keys()]) if (!registered.has(key)) disconnect(key)
    for (const key of registered) {
      void prepare(key)
      void host
        .withAgent(key, async (record) => binding(key, record.registration))
        .then((b) => audit(host, b))
        .catch(() => {})
    }
  }
  async function change(b: Binding, command: OwnerCommand) {
    const local = localOf(b)
    if (command.action === 'connect') return connectAccount(host, b, command)
    if (command.action === 'review') {
      if (command.approve) {
        const release = hold()
        try {
          await approve(b, command.id)
        } finally {
          release()
        }
        return
      }
      const result = await broker(host, b).review(command.id, false)
      if (!result.ok) throw new AgentError(result.message)
      return
    }
    if (command.action === 'audit') {
      await audit(host, b, true)
      return
    }
    if (command.action === 'login') {
      const state = await policy(local, b.registration)
      const check = () =>
        host.withAgent(b.key, async (current) => {
          if (current.registration !== b.registration) throw new AgentError(changed)
          const latest = await policy(local, b.registration)
          if (latest.settings.paused || state.version !== latest.version) throw new AgentError(changed)
        })
      const site = webAddress(command.url, state.settings)
      await check()
      const login = {
        operation: 'sign in',
        actor: 'owner',
        target: site.origin,
        trace: randomUUID(),
        policyVersion: state.version,
      } as const
      await logEvent(local, 'browser', 'started', 'Owner sign-in · ' + site.origin, undefined, login)
      const release = hold()
      void browser(local, state.settings, { op: 'login', url: site.href }, check, undefined, login)
        .then(
          () =>
            logEvent(local, 'browser', 'complete', 'Owner sign-in window closed · ' + site.origin, undefined, login),
          () =>
            logEvent(
              local,
              'browser',
              'failed',
              'Could not complete sign-in · ' +
                site.origin +
                '. Close any other agent browser window and check Playwright.',
              undefined,
              login,
            ),
        )
        .catch(() => {})
        .finally(release)
      return
    }
    await host.withAgent(b.key, async (current) => {
      if (current.registration !== b.registration) throw new AgentError(changed)
      const state = await policy(local, b.registration)
      const prior = state.pending
      async function saveChanges() {
        await savePolicy(local, state)
        for (const item of prior) {
          if (state.pending.includes(item)) continue
          await logEvent(local, 'policy', 'denied', 'Pending approval canceled after access changed', item.id, {
            trace: item.id,
            turn: item.turn,
            approval: item.id,
            operation: 'invalidate',
            actor: 'system',
            evidence: 'confirmed',
            grant: item.request.op === 'send' ? item.version : undefined,
            policyVersion: state.version,
          })
        }
      }
      if (command.action === 'notebook') {
        // Notebook permissions do not invalidate independent, pending approvals.
        const previous = state.notebook ?? defaultSharing
        if (command.version !== previous.version) throw new AgentError(changed)
        state.notebook = { ...previous, [command.document]: command.shared, version: previous.version + 1 }
        await saveChanges()
        await logEvent(
          local,
          'policy',
          'complete',
          'Owner notebook · ' + ownerFiles[command.document] + (command.shared ? ' shared' : ' withheld'),
          undefined,
          {
            actor: 'owner',
            operation: command.shared ? 'notebook.grant' : 'notebook.revoke',
            permission: command.shared ? 'read' : 'off',
            policyVersion: state.version,
          },
        )
        return
      }
      if (command.action === 'settings') {
        if (command.version !== state.version) throw new AgentError(changed)
        const settings = command.settings
        if (settings.destinations.some((v) => !destination(v)))
          throw new AgentError('Enter exact IPv4 addresses or lowercase hostnames, optionally followed by a port.')
        for (const site of settings.browserSites) webAddress('https://' + site + '/', settings)
        for (const value of [...settings.publishAt, ...settings.signupAt]) {
          const endpoint = webAddress(value, settings)
          if (endpoint.search || (settings.publishAt.includes(value) && settings.signupAt.includes(value)))
            throw new AgentError('Choose separate form URLs without query parameters.')
        }
        await logEvent(
          local,
          'policy',
          'allowed',
          'Updated ' +
            Object.keys(settings)
              .filter(
                (k) =>
                  JSON.stringify(settings[k as keyof typeof settings]) !==
                  JSON.stringify(state.settings[k as keyof typeof settings]),
              )
              .join(', '),
          undefined,
          {
            actor: 'owner',
            operation: 'settings',
            permission: settings.paused ? 'paused' : settings.network,
            controls: {
              network: settings.network,
              monitor: settings.monitor,
              paused: settings.paused,
              auditor: settings.auditor,
              publish: settings.publish,
              signup: settings.signup,
              requestsPerHour: settings.requestsPerHour,
            },
            policyVersion: state.version + 1,
          },
        )
        state.settings = settings
        state.version++
        state.pending = state.pending.filter((r) => r.request.op !== 'submit' && !settings.paused)
        await saveChanges()
        return
      }
      await lockRegistry(owner, async () => {
        const accounts = await registry(owner)
        const account = visible(accounts, b).find((a) => a.id === command.account)
        if (!account) throw new AgentError(changed)
        const previous = state.grants.find((g) => g.account === account.id)
        const label = account.provider + ' · ' + account.label
        const facts = {
          actor: 'owner',
          operation: command.action,
          account: accountFacts(account),
          grant: previous?.id,
          policyVersion: state.version,
        } as const
        if (command.action === 'disconnect') {
          await logEvent(local, 'policy', 'denied', 'Disconnected ' + label, undefined, facts)
          await forget(owner, accounts, account)
        } else if ((previous?.id ?? null) !== (command.action === 'grant' ? command.previous : command.grant))
          throw new AgentError(changed)
        state.grants = state.grants.filter((g) => g.account !== account.id)
        state.pending = state.pending.filter((r) => r.request.op !== 'send' || r.request.account !== account.id)
        if (command.action === 'grant') {
          const access = command.access
          if (access.deliver && (!access.read || account.home === 'owner'))
            throw new AgentError('Delivery requires read access to the agent’s own account.')
          if (access.targets.some((t) => !validTarget(account.provider, t)))
            throw new AgentError(
              'Check the exact email addresses, Slack channel IDs or Beeper chat IDs for ' + label + '.',
            )
          const id = randomUUID()
          state.grants.push({ ...access, id, account: account.id })
          await logEvent(
            local,
            'policy',
            'allowed',
            'Access to ' +
              label +
              ' · read ' +
              access.read +
              ' · draft ' +
              access.draft +
              ' · send ' +
              access.send +
              ' · ' +
              access.targets.join(', '),
            id,
            { ...facts, grant: id, previousGrant: previous?.id, access, permission: 'send ' + access.send },
          )
        } else if (command.action === 'revoke')
          await logEvent(local, 'policy', 'denied', 'Access revoked · ' + label, undefined, facts)
        await saveChanges()
      })
    })
    void prepare(b.key)
  }
  async function coverage(b: Binding) {
    const local = localOf(b)
    const beat = await readJson<{ at: number; registration: string }>(beatFile(local))
    const live = active.get(b.key)
    return {
      connected: live?.binding.registration === b.registration && live.channel.ready(),
      network: await mediated(local, b.registration),
      audited: (await auditState(local))?.through,
      heartbeat:
        observers.get(b.key)?.registration === b.registration && beat?.registration === b.registration
          ? beat.at
          : undefined,
    }
  }
  async function activity(key: string, query: ActivityQuery, signal?: AbortSignal): Promise<ActivityPage> {
    const { registration, timezone } = await host.withAgent(key, async (record) => record)
    const b = binding(key, registration)
    const page = await activityPage(localOf(b), timezone, query, undefined, signal)
    return host.withAgent(key, async (record) => {
      if (record.registration !== registration) throw new AgentError(changed)
      const {
        settings: { monitor, paused, auditor, network },
      } = await policy(localOf(b), registration)
      return { ...page, registration, ...(await coverage(b)), settings: { monitor, paused, auditor, network } }
    })
  }
  // Keep the latest handoff visible even when a busy VM pushes it off the activity page.
  // The directory reads only this small host file, without opening a connection to the guest.
  async function fallback(key: string, registration: string): Promise<Report['fallback']> {
    const local = config.agentRoots(key).DIR_SKY_LOCAL
    const notice = await readJson<NonNullable<Report['fallback']> & { registration: string }>(
      join(directory(local), 'fallback.json'),
    ).catch(() => null)
    if (notice?.registration === registration && now() - notice.at < 86_400_000)
      return { id: notice.id, at: notice.at, detail: notice.detail }
  }
  async function profile(key: string, command?: OwnerCommand, before?: string): Promise<Report> {
    const b = await host.withAgent(key, async (r) => binding(key, r.registration))
    if (command && command.registration !== b.registration) throw new AgentError(changed)
    const local = localOf(b)
    const signIn = command ? await change(b, command) : undefined
    const activity = await recent(local, 81, before)
    const notice = await fallback(key, b.registration)
    return host.withAgent(key, async (record) => {
      if (record.registration !== b.registration) throw new AgentError(changed)
      const { version, settings, grants, pending, folders, calendars, notebook } = await policy(local, b.registration)
      const accounts = visible(await registry(owner), b)
      return {
        version,
        settings,
        folderCount: folders?.length ?? 0,
        calendarCount: calendars?.length ?? 0,
        notebook: notebook ?? defaultSharing,
        grants: grants.filter((g) => accounts.some((a) => a.id === g.account)),
        pending: pending.filter(
          ({ request }) => request.op !== 'send' || accounts.some((a) => a.id === request.account),
        ),
        accounts,
        ...(await coverage(b)),
        signIn,
        ...(notice && { fallback: notice }),
        activity: activity.slice(0, 80),
        before: activity.length > 80 ? activity[79].id : undefined,
        findings: (await readJson<Activity[]>(join(directory(local), 'findings.json'))) ?? [],
      }
    })
  }
  return {
    profile,
    activity,
    fallback,
    async datasetView(key: string, registration: string, input: ViewQuery) {
      const request = viewQuery.parse(input)
      return (await broker(host, binding(key, registration)).request({ op: 'dataset', request })).dataset
    },
    async beginWork(key: string, operation: string, turn?: string, workId?: string) {
      const local = config.agentRoots(key).DIR_SKY_LOCAL
      const { registration, started } = await host.withAgent(key, async (record) => ({
        registration: record.registration,
        started: await logEvent(local, 'work', 'started', 'Owner request · ' + operation, undefined, {
          actor: 'owner',
          operation,
          turn,
          workId,
        }),
      }))
      return async (reported: boolean, selected?: string) =>
        host.withAgent(key, async (record) => {
          if (record.registration !== registration) return
          await logEvent(
            local,
            'work',
            reported ? 'complete' : 'failed',
            reported ? 'Agent responded · ' + operation : 'No confirmed response · ' + operation,
            started.id,
            {
              actor: 'agent',
              operation,
              trace: started.id,
              turn,
              workId: selected ?? workId,
              evidence: reported ? 'reported' : 'unconfirmed',
            },
          )
        })
    },
    prepare,
    disconnect,
    async detach(id: string) {
      host.requireOwner()
      const { agents, problems } = await host.list()
      await lockRegistry(owner, async () => {
        const accounts = await registry(owner)
        const account = accounts.find((a) => a.id === id)
        if (
          !account ||
          problems?.length ||
          account.home === 'owner' ||
          agents.some((a) => a.registration === account.home)
        )
          throw new AgentError('Check the agent profile. This connection may still have an owner.')
        await forget(owner, accounts, account)
      })
    },
    async accounts() {
      host.requireOwner()
      const { agents } = await host.list()
      return (await registry(owner)).map(({ id, label, provider, home }) => ({
        id,
        label,
        provider,
        owner: home === 'owner' ? 'You' : (agents.find((a) => a.registration === home)?.name ?? 'Disconnected agent'),
        key: agents.find((a) => a.registration === home)?.key,
      }))
    },
    start() {
      void scan()
      const timer = setInterval(() => void scan(), 15000)
      timer.unref()
      return () => {
        stopped = true
        clearInterval(timer)
        for (const key of [...active.keys(), ...observers.keys()]) disconnect(key)
      }
    },
  }
}
export type BrokerManager = ReturnType<typeof createBrokerManager>
