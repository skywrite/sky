import { join } from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import type { AgentSummary, MaintenanceItem } from '../types.ts'
import { escalated, type HostPhase } from './hostRepair.ts'
import type { Incident, MaintenanceReport } from './report.ts'

const minute = 60_000
type Registration = Pick<AgentSummary, 'key' | 'registration'>
type Saved = { registration: string; items: MaintenanceItem[]; offlineSince?: number; phases?: Record<string, string> }
export type Reachability = 'online' | 'offline' | 'exhausted' | 'credentials' | 'stopped'
export type ReadMaintenance = (port: number, key: string) => Promise<MaintenanceReport | undefined>

const hostMessages: Record<HostPhase, string> = {
  queued: 'Sky will check the VM when the agent is active and idle.',
  investigating: 'Sky is investigating with its own Pi connection.',
  unavailable: 'Sky could not finish its recovery check and will retry automatically.',
  attention:
    'Sky could not complete repeated recovery checks. Check the VM and the Agent recovery model. Sky will keep retrying.',
  limit: 'The daily shared model limit was reached. Sky will check again when requests are available.',
  applied: 'Sky sent a recovery action. Waiting for the original operation to succeed.',
  blocked: 'Sky found no safe automatic fix. Review the connection and recent activity.',
}

function repairMessage(item: Incident, parent?: HostPhase) {
  if (parent) return hostMessages[parent]
  if (item.state === 'blocked') return 'The repair did not restore service. Review the latest activity.'
  switch (item.repair?.phase) {
    case 'investigating':
      return 'The agent is investigating with its coding harness.'
    case 'guided':
      return 'Sky has given the agent a recovery step to check.'
    case 'verifying':
      return 'Waiting for a successful retry of the original operation.'
    default:
      return 'The agent needs help from Sky to recover.'
  }
}

function describe(item: Incident, parent?: HostPhase): MaintenanceItem {
  const { id, at, workId, target, component, attempts, code } = item
  let state = item.state
  const name = {
    'day-start': 'Day startup',
    'automation-worker': 'The automation worker',
    'automation-config': 'Reading automation settings or history',
    heartbeat: 'Heartbeat',
    projects: 'Projects',
    automation: 'A scheduled automation',
    assignment: 'An assignment',
    watchdog: 'Sky',
    update: 'The Sky update',
    updater: 'The updater',
    records: 'Guest health',
  }[component]
  const service = {
    startup: 'Sky could not finish starting.',
    crash: 'Sky exited unexpectedly.',
    scheduler: 'Scheduled checks stalled.',
    service: 'Sky stopped responding.',
  }
  let message: string
  let open: MaintenanceItem['open']
  if (component === 'records')
    message = 'Sky could not read the maintenance records. Check guest storage and permissions.'
  else if (component === 'updater') {
    message = 'The Sky update failed or was blocked. Review the update in the agent’s About Sky settings.'
    open = 'settings/about'
  } else if (component === 'watchdog') {
    const reason = service[item.reason ?? 'service']
    const tried = attempts ? ' Sky attempted ' + attempts + (attempts === 1 ? ' restart.' : ' restarts.') : ''
    message =
      reason +
      tried +
      (item.retiredLocal ? ' Sky deselected the local service and preserved its changes.' : '') +
      (state === 'verified'
        ? ' The service answered and a new scheduled pass finished.'
        : state === 'blocked'
          ? ' Automatic restarts stopped. Check the service logs in the VM.'
          : ' Waiting for the service and a completed scheduled pass.')
  } else if (component === 'update') {
    const build = target ? ' ' + target.slice(0, 9) : ''
    if (state === 'blocked') open = 'settings/about'
    message =
      state === 'verified'
        ? 'Sky verified update' + build + ' after restart.'
        : state === 'checking'
          ? 'Sky is checking update' + build + '.'
          : state === 'decision'
            ? 'Update' + build + ' needs your answer. Review the evidence in Profile.'
            : 'Sky could not confirm update' + build + '. Review the report, Heartbeat and update settings.'
  } else if (state !== 'verified' && (item.repair || parent)) {
    const reason = item.signals?.at(-1)
    const details: Partial<Record<NonNullable<Incident['signals']>[number], string>> = {
      deadline: ' The last turn reached its time limit.',
      connection: ' The shared model connection was unavailable.',
      worker: ' The worker stopped mid-turn.',
      disabled: ' Shared model access is off.',
      disconnected: ' The model provider is disconnected.',
    }
    const detail = (reason && details[reason]) ?? ''
    const status = repairMessage(item, parent)
    if (parent) state = ['blocked', 'limit', 'attention'].includes(parent) ? 'blocked' : 'checking'
    message = name + ' failed ' + attempts + ' times.' + detail + ' ' + status
    if (state === 'blocked') open = 'automations'
  } else {
    if (state === 'blocked' && !workId) open = 'automations'
    const failed =
      name + ' failed ' + attempts + (attempts === 1 ? ' time' : ' times') + (code ? ' (' + code + ')' : '') + '.'
    message =
      failed +
      ' ' +
      (state === 'verified'
        ? component === 'day-start'
          ? 'Sky confirmed that the day now has a saved start time.'
          : 'A scheduled retry succeeded.'
        : state === 'decision'
          ? 'The repair needs your answer in Work.'
          : state === 'blocked'
            ? workId
              ? 'Recovery is unconfirmed. Review the repair in Work.'
              : 'Recovery is unconfirmed. Check whether Heartbeat is active.'
            : workId
              ? 'Follow the investigation in Work.'
              : 'Waiting for the agent to investigate.')
  }
  return { id, at, state, message, ...(workId && { workId }), ...(target && { target }), ...(open && { open }) }
}

/** Log stable transitions only once, even across an owner service restart. */
export function maintenanceNotices() {
  const current = new Map<string, Saved & { checked: number }>()
  const lookup = (record: Registration) => {
    const saved = current.get(record.key)
    return saved?.registration === record.registration ? saved : undefined
  }
  async function stopped(key: string, local: string) {
    current.delete(key)
    // A subsequent start gets its own outage window. Keep the guest's prior history for deduplication.
    const file = join(local, 'maintenance-report.json')
    const saved = await readJson<Saved>(file)
    if (saved?.offlineSince !== undefined)
      await writeJson(file, {
        registration: saved.registration,
        items: saved.items.filter((item) => item.id !== 'offline'),
      })
  }
  return {
    stopped,
    retain(keys: string[]) {
      for (const key of current.keys()) if (!keys.includes(key)) current.delete(key)
    },
    remove(key: string) {
      current.delete(key)
    },
    items(record: Registration) {
      return lookup(record)?.items
    },
    async refresh(
      record: Registration,
      local: string,
      now: number,
      state: Reachability,
      read: () => Promise<MaintenanceReport | undefined>,
      assist?: (incident: Incident) => Promise<HostPhase | undefined>,
    ) {
      const { key, registration } = record
      if (state === 'stopped') return stopped(key, local)
      const cached = lookup(record)
      if (cached && state === 'online' && cached.offlineSince === undefined && now - cached.checked < minute) return
      const file = join(local, 'maintenance-report.json')
      const saved = await readJson<Saved>(file).catch(() => undefined)
      const previous = saved?.registration === registration && Array.isArray(saved.items) ? saved : undefined
      const before = previous?.items ?? []
      let items = before.filter((item) => item.id !== 'offline')
      let phases = previous?.phases ?? {}
      const offlineSince = previous?.offlineSince ?? now
      let unavailable = state !== 'online'
      if (!unavailable) {
        try {
          const report = await read()
          if (report?.agent === key) {
            phases = {}
            items = []
            for (const item of report.items) {
              const parent = escalated(item) ? await assist?.(item).catch(() => 'unavailable' as const) : undefined
              if (parent) phases[item.id] = 'host-' + parent
              else if (item.repair) phases[item.id] = item.repair.phase
              items.push(describe(item, parent))
            }
          } else if (report) unavailable = true
        } catch {
          unavailable = true
        }
      }
      if (unavailable && (state === 'exhausted' || state === 'credentials' || now - offlineSince >= 10 * minute)) {
        const message =
          state === 'exhausted'
            ? 'Sky reached the VM restart limit. Check the agent before starting it again.'
            : state === 'credentials'
              ? 'A direct credential prevents automatic startup. Review the binding in Profile.'
              : state === 'online'
                ? 'Sky could not verify the guest’s maintenance report for ten minutes. Check the VM setup and Sky version.'
                : 'Sky has not answered for ten minutes. Check the VM and service logs before restarting.'
        items.unshift({ id: 'offline', at: offlineSince, state: 'blocked', message })
      }
      const next: Saved = { registration, items, phases, ...(unavailable && { offlineSince }) }
      // An Activity or storage failure should not hide a current decision from Needs You.
      current.set(key, { ...next, checked: now })
      if ((previous || items.length || unavailable) && JSON.stringify(previous) !== JSON.stringify(next)) {
        const { logEvent } = await import('../broker/state.ts')
        for (const item of items) {
          if (
            before.some(
              (old) =>
                old.id === item.id && old.state === item.state && previous?.phases?.[item.id] === phases[item.id],
            )
          )
            continue
          const observed = item.id === 'offline' || phases[item.id]?.startsWith('host-')
          const status = item.state === 'verified' ? 'complete' : item.state === 'checking' ? 'started' : 'review'
          await logEvent(local, 'work', status, item.message, undefined, {
            operation: 'maintenance',
            actor: observed ? 'system' : 'agent',
            evidence: observed ? 'observed' : 'reported',
            workId: item.workId,
          })
        }
        await writeJson(file, next)
      }
    },
  }
}
