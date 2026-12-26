import { join } from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import type { AgentNotice, AgentSummary, MaintenanceItem } from '../types.ts'
import type { Incident, MaintenanceReport } from './report.ts'

const minute = 60_000
type Registration = Pick<AgentSummary, 'key' | 'name' | 'registration'>
type Saved = { registration: string; items: MaintenanceItem[]; offlineSince?: number }
export type Reachability = 'online' | 'offline' | 'exhausted' | 'credentials' | 'stopped'
export type ReadMaintenance = (port: number, key: string) => Promise<MaintenanceReport | undefined>

function describe(item: Incident): MaintenanceItem {
  const { id, at, state, workId, target, component, attempts, code } = item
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
              : 'No repair has started. Check Heartbeat and Projects in Automations.'
            : workId
              ? 'Follow the investigation in Work.'
              : 'Waiting for Heartbeat to investigate.')
  }
  return { id, at, state, message, ...(workId && { workId }), ...(target && { target }), ...(open && { open }) }
}

/** The host owns delivery. Polling the sidebar never contacts a VM or appends history.
 * Only stable transitions are logged, even across an owner service restart. */
export function maintenanceNotices() {
  const current = new Map<string, Saved & { name: string; checked: number }>()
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
    alerts(): AgentNotice[] {
      const notices: AgentNotice[] = []
      for (const [key, { name, items }] of current) {
        const action = items.find((item) => item.state === 'decision' || item.state === 'blocked')
        if (action) notices.push({ key, name, message: action.message, workId: action.workId })
      }
      return notices
    },
    async refresh(
      record: Registration,
      local: string,
      now: number,
      state: Reachability,
      read: () => Promise<MaintenanceReport | undefined>,
    ) {
      const { key, name, registration } = record
      if (state === 'stopped') return stopped(key, local)
      const cached = lookup(record)
      if (cached && state === 'online' && cached.offlineSince === undefined && now - cached.checked < minute) {
        cached.name = name
        return
      }
      const file = join(local, 'maintenance-report.json')
      const saved = await readJson<Saved>(file).catch(() => undefined)
      const previous = saved?.registration === registration && Array.isArray(saved.items) ? saved : undefined
      const before = previous?.items ?? []
      let items = before.filter((item) => item.id !== 'offline')
      const offlineSince = previous?.offlineSince ?? now
      let unavailable = state !== 'online'
      if (!unavailable) {
        try {
          const report = await read()
          if (report?.agent === key) items = report.items.map(describe)
          else if (report) unavailable = true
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
      const next: Saved = { registration, items, ...(unavailable && { offlineSince }) }
      // An Activity or storage failure should not hide a current decision from the sidebar.
      current.set(key, { ...next, name, checked: now })
      if ((previous || items.length || unavailable) && JSON.stringify(previous) !== JSON.stringify(next)) {
        const { logEvent } = await import('../broker/state.ts')
        for (const item of items) {
          if (before.some((old) => old.id === item.id && old.state === item.state)) continue
          const offline = item.id === 'offline'
          const status = item.state === 'verified' ? 'complete' : item.state === 'checking' ? 'started' : 'review'
          await logEvent(local, 'work', status, item.message, undefined, {
            operation: 'maintenance',
            actor: offline ? 'system' : 'agent',
            evidence: offline ? 'observed' : 'reported',
            workId: item.workId,
          })
        }
        await writeJson(file, next)
      }
    },
  }
}
