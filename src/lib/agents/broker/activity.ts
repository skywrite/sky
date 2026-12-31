import { z } from 'zod'
import { Id } from '#lib/workstreams/types.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import type { Activity, Coverage } from './protocol.ts'
import { history, now } from './state.ts'

const categories = {
  sends: (e: Activity) =>
    e.source === 'message' && e.operation === 'send' && e.status === 'complete' && e.evidence === 'confirmed',
  reads: (e: Activity) =>
    e.source === 'message' && e.operation === 'read' && e.status === 'complete' && e.evidence === 'confirmed',
  forms: (e: Activity) =>
    e.source === 'browser' &&
    (e.operation === 'publish' || e.operation === 'signup') &&
    e.status === 'complete' &&
    e.evidence === 'confirmed',
  uncertain: (e: Activity) =>
    e.status === 'failed' && (e.operation === 'send' || e.operation === 'publish' || e.operation === 'signup'),
  gaps: (e: Activity) => (e.source === 'linux' || e.source === 'network') && e.status === 'warning',
  findings: (e: Activity) => e.source === 'audit' && (e.status === 'warning' || e.status === 'failed'),
  allowed: (e: Activity) => e.source === 'network' && e.status === 'allowed',
  denied: (e: Activity) => e.source === 'network' && e.status === 'denied',
  sockets: (e: Activity) => e.source === 'linux' && !!e.endpoint,
  processes: (e: Activity) => e.source === 'linux' && e.status === 'observed' && !e.endpoint,
  ungrouped: (e: Activity) =>
    !e.endpoint &&
    ((e.source === 'network' && (e.status === 'allowed' || e.status === 'denied')) ||
      (e.source === 'linux' && e.status === 'observed' && !e.process)),
}
export type Category = keyof typeof categories
const keys = Object.keys(categories) as Category[]
export const activityQuery = z.strictObject({
  feed: z.enum(['highlights', 'all']).default('all'),
  period: z.enum(['today', 'week', 'month', 'all']).default('today'),
  source: z.enum(['message', 'policy', 'browser', 'linux', 'network', 'software', 'audit', 'work']).optional(),
  q: z.string().trim().max(200).optional(),
  category: z.enum(keys).optional(),
  network: z.enum(['all', 'repeated', 'addresses', 'hints', 'processes']).default('all'),
  endpoint: z.string().max(80).optional(),
  trace: z.uuid().optional(),
  event: z.uuid().optional(),
  match: z.uuid().optional(),
  policy: z.coerce.number().int().min(0).optional(),
  turn: z.uuid().optional(),
  workId: Id.optional(),
  grant: z.uuid().optional(),
  account: z.uuid().optional(),
  before: z.uuid().optional(),
  offset: z.coerce.number().int().min(0).max(50000).default(0),
})
export type ActivityQuery = z.infer<typeof activityQuery>
type Endpoint = NonNullable<Activity['endpoint']>
function address({ transport, ip, port }: Endpoint) {
  return transport.toUpperCase() + ' ' + (ip.includes(':') ? '[' + ip + ']' : ip) + ':' + port
}
function matches(event: Activity, query: ActivityQuery, missingReceipt: boolean) {
  if (query.source && event.source !== query.source) return false
  if (query.category && !categories[query.category](event) && !(query.category === 'uncertain' && missingReceipt))
    return false
  if (query.endpoint && (!event.endpoint || address(event.endpoint) !== query.endpoint)) return false
  if (query.trace && event.trace !== query.trace) return false
  if (query.event && event.id !== query.event) return false
  if (query.match && event.id !== query.match && event.match !== query.match) return false
  if (query.policy !== undefined && (event.operation !== 'settings' || event.policyVersion !== query.policy))
    return false
  if (query.turn && event.turn !== query.turn) return false
  if (query.workId && event.workId !== query.workId) return false
  if (query.grant && event.grant !== query.grant && event.previousGrant !== query.grant) return false
  if (query.account && event.account?.id !== query.account) return false
  if (!query.q) return true
  return [
    event.id,
    event.detail,
    event.ref,
    event.status,
    event.source,
    event.operation,
    event.actor,
    event.evidence,
    event.trace,
    event.permission,
    event.approval,
    event.grant,
    event.previousGrant,
    event.access?.targets.join(' '),
    event.citations?.join(' '),
    event.packages?.join(' '),
    event.turn,
    event.workId,
    event.receipt,
    event.account?.id,
    event.account?.label,
    event.account?.provider,
    event.account?.owner,
    event.target,
    event.process?.name,
    event.endpoint?.host,
    event.endpoint && address(event.endpoint),
  ]
    .join(' ')
    .toLowerCase()
    .includes(query.q.toLowerCase())
}

type Destination = {
  address: string
  first: number
  last: number
  allowed: number
  denied: number
  sockets: number
  hints: string[]
  newHints: string[]
  processes: string[]
  newProcesses: string[]
  newAddress: boolean
}
const pageSize = 50
const groupSize = 12
const summaryLimit = 50000

// Collapse routine traffic before pagination so a burst of Linux samples
// cannot bury an approval. Every drill-down and search uses the original rows.
function highlights(query: ActivityQuery) {
  if (
    query.feed !== 'highlights' ||
    query.source ||
    query.q ||
    query.category ||
    query.endpoint ||
    query.trace ||
    query.event ||
    query.match ||
    query.policy !== undefined ||
    query.turn ||
    query.workId ||
    query.grant ||
    query.account
  )
    return
  const seen = new Set<string>()
  return (event: Activity) => {
    if (event.source === 'work' && (event.operation === 'harness.fallback' || event.operation === 'codex.relay')) {
      if (seen.has(event.operation)) return false
      seen.add(event.operation)
      return true
    }
    if (categories.gaps(event)) {
      if (seen.has('gaps')) return false
      seen.add('gaps')
      return true
    }
    if (categories.allowed(event) || categories.sockets(event) || categories.processes(event)) return false
    if (categories.denied(event)) {
      if (seen.has('denied')) return false
      seen.add('denied')
      return true
    }
    if (!event.trace || event.source === 'audit' || event.status === 'warning') return true
    if (
      seen.has(event.trace) &&
      (event.status === 'started' ||
        event.status === 'observed' ||
        event.status === 'review' ||
        (event.operation === 'approve' && event.status === 'allowed'))
    )
      return false
    if (
      event.status === 'complete' ||
      event.status === 'failed' ||
      event.operation === 'decline' ||
      event.operation === 'invalidate'
    )
      seen.add(event.trace)
    return true
  }
}

// Scan the full selected interval for the overview, independently of the
// timeline page. Keep the comparison bounded even on a very busy VM.
export async function activityPage(
  local: string,
  timezone: string,
  query: ActivityQuery,
  at = now(),
  signal?: AbortSignal,
) {
  const day = Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timezone)
  const days = { today: 1, week: 7, month: 30, all: 0 }[query.period]
  const boundary = (n: number) => day.subtract({ days: n }).startOfDay().epochMilliseconds
  const since = days ? boundary(days - 1) : 0
  const compareFrom = days ? boundary(days + 6) : 0
  const groups = new Map<string, Destination>()
  const previousHosts = new Set<string>()
  const previousHints = new Set<string>()
  const previousSockets = new Set<string>()
  const pairs = new Set<string>()
  const names = new Map<string, Set<string>>()
  const hints = new Map<string, Set<string>>()
  const outcomes = new Set<string>()
  const missingOutcomes: string[] = []
  const counts = Object.fromEntries(keys.map((k) => [k, 0])) as Record<Category, number>
  const events: Activity[] = []
  let scanned = 0,
    total = 0,
    partial = false,
    baselinePartial = false
  let collecting = !query.before
  const highlight = highlights(query)
  for await (const e of history(local, compareFrom)) {
    signal?.throwIfAborted()
    const current = e.at >= since
    // The worker can disappear between dispatch and its final write. A
    // missing receipt is reason to check, never reason to resend.
    let missingReceipt = false
    if (
      current &&
      scanned < summaryLimit &&
      (e.operation === 'send' || e.operation === 'signup' || e.operation === 'publish')
    ) {
      if ((e.status === 'complete' || e.status === 'failed') && e.ref) outcomes.add(e.ref)
      if (e.status === 'started' && at - e.at > 180000 && !outcomes.has(e.id)) {
        missingReceipt = true
        counts.uncertain++
      }
    }
    if (current && events.length <= pageSize) {
      const include = !highlight || missingReceipt || (scanned < summaryLimit && highlight(e))
      if (collecting && include && matches(e, query, missingReceipt)) {
        events.push(e)
        if (missingReceipt && events.length <= pageSize) missingOutcomes.push(e.id)
      }
      if (e.id === query.before) collecting = true
    }
    if (++scanned > summaryLimit) {
      baselinePartial = true
      if (current) partial = true
      if (highlight || !current || events.length > pageSize) break
      continue
    }
    if (current) {
      total++
      for (const key of keys) if (categories[key](e)) counts[key]++
    }
    if (!e.endpoint || !(categories.allowed(e) || categories.denied(e) || categories.sockets(e))) continue
    const key = address(e.endpoint)
    const name = e.process?.name
    if (!current) {
      if (e.source === 'network') {
        previousHosts.add(key)
        if (e.endpoint.host) previousHints.add(e.endpoint.host)
      } else {
        previousSockets.add(key)
        if (name) pairs.add(key + ' ' + name)
      }
      continue
    }
    let group = groups.get(key)
    if (!group) {
      group = {
        address: key,
        first: e.at,
        last: e.at,
        allowed: 0,
        denied: 0,
        sockets: 0,
        hints: [],
        newHints: [],
        processes: [],
        newProcesses: [],
        newAddress: false,
      }
      groups.set(key, group)
      names.set(key, new Set())
      hints.set(key, new Set())
    }
    group.first = Math.min(e.at, group.first)
    group.last = Math.max(e.at, group.last)
    if (e.source === 'linux') {
      group.sockets++
      if (name) names.get(key)!.add(name)
    } else {
      if (e.status === 'allowed') group.allowed++
      else group.denied++
      if (e.endpoint.host) hints.get(key)!.add(e.endpoint.host)
    }
  }
  const destinations = [...groups.values()]
  const newNames = new Set<string>()
  let unfamiliar = 0,
    changedPairs = 0,
    repeated = 0
  for (const d of destinations) {
    const processes = [...names.get(d.address)!]
    const hosts = [...hints.get(d.address)!]
    d.hints = hosts.slice(0, 6)
    d.processes = processes.slice(0, 6)
    if (d.denied >= 3) repeated++
    if (baselinePartial) continue
    // Compare like with like. A silent gateway is not a host baseline.
    const previous = d.allowed + d.denied ? previousHosts : previousSockets
    if (previous.size && !previous.has(d.address)) {
      d.newAddress = true
      unfamiliar++
    }
    if (previousSockets.has(d.address)) {
      const changed = processes.filter((p) => !pairs.has(d.address + ' ' + p))
      changedPairs += changed.length
      d.newProcesses = changed.slice(0, 6)
      d.processes = [...new Set([...d.newProcesses, ...d.processes])].slice(0, 6)
    }
    if (previousHints.size) {
      const changed = hosts.filter((h) => !previousHints.has(h))
      for (const h of changed) newNames.add(h)
      d.newHints = changed.slice(0, 6)
      d.hints = [...new Set([...d.newHints, ...d.hints])].slice(0, 6)
    }
  }
  const rank = (d: Destination) =>
    d.denied >= 3 ? 4 : d.denied ? 3 : d.newProcesses.length || d.newHints.length ? 2 : d.newAddress ? 1 : 0
  const selected = destinations.filter((d) => {
    switch (query.network) {
      case 'repeated':
        return d.denied >= 3
      case 'addresses':
        return d.newAddress
      case 'hints':
        return d.newHints.length > 0
      case 'processes':
        return d.newProcesses.length > 0
      case 'all':
        return true
    }
  })
  selected.sort(
    (a, b) =>
      rank(b) - rank(a) || b.denied - a.denied || b.allowed + b.sockets - a.allowed - a.sockets || b.last - a.last,
  )
  const offset = Math.min(query.offset, Math.max(0, Math.floor((selected.length - 1) / groupSize) * groupSize))
  return {
    timezone,
    since,
    counts,
    total,
    partial,
    baselinePartial,
    comparison: !!days && !baselinePartial && !!(previousHosts.size || previousSockets.size),
    unfamiliar,
    newNames: newNames.size,
    changedPairs,
    repeated,
    destinationCount: groups.size,
    offset,
    groupSize,
    selectedCount: selected.length,
    destinations: selected.slice(offset, offset + groupSize),
    missingOutcomes,
    events: events.slice(0, pageSize),
    before: events.length > pageSize ? events[pageSize - 1].id : undefined,
  }
}
export type ActivityPage = Awaited<ReturnType<typeof activityPage>> & Coverage & { registration: string }
