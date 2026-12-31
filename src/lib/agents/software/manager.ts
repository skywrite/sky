import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { AGENTS_FOLDER } from '#shared/config/roots.ts'
import { AgentError, setupBusy, type AgentsHost } from '../host.ts'
import { findSmolvm, type Roots } from '../runtime.ts'
import { launchBroker } from './connection.ts'
import { due, pendingReviews, toolsDue, type Entry, type SoftwareCommand, type SoftwareReport } from './policy.ts'
import { beginInstallation, entry, jobs, now, reconcile, record, save } from './state.ts'
import { idle } from './worker.ts'

type Config = { DIR_SKY_LOCAL: string; agentRoots(key: string): Roots }
const changed = 'This agent has changed. Refresh the profile before managing software.'
const busy = 'Wait for setup or the current package operation to finish, then try again.'

export function createAgentSoftware(host: AgentsHost, config: Config, hold: () => () => void) {
  const channels = new Map<string, ReturnType<typeof launchBroker>>()
  const opening = new Map<string, Promise<void>>()
  let stopped = false

  async function profile(key: string, command?: SoftwareCommand | 'scheduled'): Promise<SoftwareReport> {
    const roots = config.agentRoots(key)
    return host.withAgent(key, async ({ registration, port }) => {
      if (command && command !== 'scheduled' && command.registration !== registration) throw new AgentError(changed)
      const { state, running } = await reconcile(roots, registration)
      const report = (progress?: string): SoftwareReport => ({
        ...state,
        running: progress,
        connected: channels.get(key)?.ready() ?? false,
      })
      if (!command) return report(running)
      if (running) throw new AgentError(busy)
      let approved: Entry | undefined
      if (command !== 'scheduled') {
        if (command.action === 'settings') {
          state.settings = command.settings
          await save(roots, state)
          return report()
        }
        if (command.action !== 'check' && command.action !== 'tools') {
          approved = pendingReviews(state.history).find((item) => item.id === command.id)
          if (!approved) throw new AgentError('This package review is no longer pending. Refresh the profile.')
          if (command.action === 'decline') {
            await record(roots, state, {
              ...entry(approved.kind, approved.packages, approved.source),
              reviewed: approved.id,
              status: 'denied',
              message: 'Declined by the owner.',
            })
            return report()
          }
          if (approved.kind === 'install' && state.settings.install === 'off')
            throw new AgentError('Enable package installation before approving this request.')
        }
      }
      const kind =
        command === 'scheduled'
          ? (due(state, now()) ?? (toolsDue(state, now()) ? 'tools' : undefined))
          : (approved?.kind ?? (command.action === 'tools' ? 'tools' : 'weekly'))
      if (!kind) return report()
      if (await setupBusy(roots)) throw new AgentError(busy)
      if (kind !== 'install' && !(await idle(port)))
        throw new AgentError('Start the agent and wait for it to finish its current work, then retry.')
      const task = entry(kind, approved?.packages ?? [], approved?.source)
      if (approved) task.reviewed = approved.id
      await beginInstallation(
        roots,
        task,
        approved ? 'review' : command === 'scheduled' ? 'scheduled' : 'manual',
        command === 'scheduled' ? 'system' : 'owner',
      )
      await jobs(roots).start({ roots, port, registration, entry: task, approved, access: state.settings.install })
      return report(
        kind === 'install'
          ? 'Starting installation'
          : kind === 'tools'
            ? 'Checking portable tools'
            : 'Checking for Ubuntu updates',
      )
    })
  }

  async function open(key: string) {
    if (stopped || channels.has(key)) return
    const registration = await host.withAgent(key, async (record) => record.registration)
    await host.assignmentPort(key)
    const binary = await findSmolvm()
    if (!binary) return
    await host.withAgent(key, async (current) => {
      if (stopped || registration !== current.registration) return
      const channel = launchBroker(
        { binary, key, registration, owner: config.DIR_SKY_LOCAL, roots: config.agentRoots(key) },
        hold,
        () => channels.delete(key),
      )
      channels.set(key, channel)
      if (stopped) channel.stop()
    })
  }
  function prepare(key: string) {
    if (channels.has(key) || stopped) return
    const pending = opening.get(key)
    if (pending) return pending
    const connection = open(key)
      .catch(() => {})
      .finally(() => opening.delete(key))
    opening.set(key, connection)
    return connection
  }
  let nextCheck = 0
  async function scan() {
    if (stopped || host.identity()) return
    const entries = await readdir(join(config.DIR_SKY_LOCAL, AGENTS_FOLDER), { withFileTypes: true }).catch(() => [])
    const registered = new Set(entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name))
    for (const [key, channel] of channels) if (!registered.has(key)) channel.stop()
    const check = now() >= nextCheck
    if (check) nextCheck = now() + 60_000
    for (const key of registered) {
      void prepare(key)
      // A guest can lose its socket without losing host maintenance. Never start a stopped VM.
      if (check)
        void host
          .assignmentPort(key)
          .then(() => (stopped ? undefined : profile(key, 'scheduled')))
          .catch(() => {})
    }
  }
  return {
    profile,
    prepare,
    disconnect(key: string) {
      channels.get(key)?.stop()
    },
    start() {
      void scan()
      const timer = setInterval(() => void scan(), 10_000)
      timer.unref()
      return () => {
        stopped = true
        clearInterval(timer)
        for (const channel of channels.values()) channel.stop()
      }
    },
  }
}
export type AgentSoftware = ReturnType<typeof createAgentSoftware>
