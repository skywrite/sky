import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { activityPage, activityQuery } from './activity.ts'
import { processSample, recentDecisions } from './monitor.ts'
import { decision, endpoint } from './network.ts'
import type { Activity } from './protocol.ts'
import { defaults, directory } from './state.ts'

const midnight = Instant.from('2026-03-08T05:00Z').epochMilliseconds
const at = Instant.from('2026-03-09T03:59Z').epochMilliseconds
const flow = { machine: 'test', ip: '203.0.113.7', port: 443, host: 'EXAMPLE.COM' }
const allowed = decision(defaults, flow, 4)
const denied = decision({ ...defaults, network: 'restrict' }, flow, 5)
function entry(when: number, fields: Partial<Activity> = {}): Activity {
  return { id: randomUUID(), at: when, source: 'network', status: 'allowed', detail: 'Sample', ...fields }
}
function socket(when: number, name: string) {
  const sample = processSample('+47 1 1000 123 ' + name + ' | tcp 203.0.113.7:443', [], when)!
  return entry(when, { source: 'linux', status: 'observed', detail: sample.detail, ...sample.facts })
}
async function persist(local: string, events: Activity[]) {
  const dir = join(directory(local), 'activity')
  await mkdir(dir, { recursive: true })
  const files = new Map<number, string[]>()
  for (const event of events) {
    const day = Math.floor(event.at / 86400000)
    if (!files.has(day)) files.set(day, [])
    files.get(day)!.push(JSON.stringify(event))
  }
  for (const [day, lines] of files) await writeFile(join(dir, day + '.jsonl'), lines.join('\n') + '\n{"unfinished"')
}
test('A TCP decision and a sampled Linux socket stay separate even with a likely link', () => {
  const permit = entry(at - 1, allowed.facts)
  const refusal = entry(at - 1, { status: 'denied', ...denied.facts })
  const row = '+47 1 1000 123 curl | tcp 203.0.113.7:443'
  const match = (network: Activity[], sample = row) => processSample(sample, network, at)?.facts.match
  const ipv6 = endpoint('2001:0db8:0000:0000:0000:0000:0000:0001', 443, 'tcp')
  const v6 = entry(at, { endpoint: ipv6 })
  assert({
    given: 'a denial, ambiguous connection times, legacy text, UDP, another port and a canonical IPv6 match',
    should: 'link only one recent allowed TCP decision on the same IP and port',
    actual: [
      match([permit]),
      match([refusal]),
      match([permit, entry(at, allowed.facts)]),
      match([entry(at, { detail: '203.0.113.7:443' })]),
      match([{ ...permit, at: at - 15000 }]),
      match([permit], row.replace('tcp', 'udp')),
      match([permit], row.replace('443', '80')),
      match([v6], '+1 0 1000 7 curl | tcp6 2001:db8::1:443'),
      denied.facts.permission,
      denied.facts.policyVersion,
      processSample(row + ' private', [], at),
      processSample(row, [], at)?.facts.evidence,
    ],
    expected: [
      permit.id,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      v6.id,
      'outside allowlist',
      5,
      undefined,
      'reported',
    ],
  })
})
test('A busy Linux stream cannot turn an ambiguous match into a unique one', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-activity-'))
  try {
    const records = [
      entry(at - 500, allowed.facts),
      ...Array.from({ length: 125 }, (_, i) => socket(at - 400 + i, 'curl')),
      entry(at - 1, allowed.facts),
    ]
    await persist(local, records)
    const candidates = await recentDecisions(local, at)
    assert({
      given: 'two allows separated by more than one page of Linux samples',
      should: 'include both host decisions in the comparison',
      actual: candidates.map((e) => e.id),
      expected: [records.at(-1)!.id, records[0].id],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})
test('Highlights keep actions visible during a burst of network and process records', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-activity-'))
  try {
    const trace = randomUUID()
    const send = { source: 'message', operation: 'send', trace } as const
    const review = entry(at - 500000, { ...send, status: 'review', detail: 'Check target' })
    const approval = entry(at - 490000, { trace, source: 'policy', operation: 'approve' })
    const dispatch = entry(at - 480000, { ...send, status: 'started' })
    const receipt = entry(at - 470000, { ...send, status: 'complete', ref: dispatch.id, evidence: 'confirmed' })
    const unresolved = entry(at - 460000, { ...send, trace: randomUUID(), status: 'started' })
    const warning = entry(at - 450000, { source: 'linux', status: 'warning' })
    const refusal = entry(at - 300, { ...denied.facts, status: 'denied' })
    const sample = socket(at - 1, 'worker')
    const events = [
      review,
      approval,
      dispatch,
      receipt,
      unresolved,
      entry(at - 451000, { source: 'network', status: 'warning' }),
      warning,
      entry(at - 400, { ...denied.facts, status: 'denied' }),
      refusal,
      ...Array.from({ length: 120 }, (_, i) => socket(at - 200 + i, 'curl')),
      entry(at - 2, allowed.facts),
      { ...sample, endpoint: undefined },
    ]
    await persist(local, events)
    const page = (filter: object = {}) =>
      activityPage(local, 'UTC', activityQuery.parse({ feed: 'highlights', ...filter }), at)
    const highlights = await page()
    const raw = await page({ feed: 'all' })
    const first = await page({ category: 'sockets' })
    const next = await page({ category: 'sockets', before: first.before })
    assert({
      given: 'a resolved send, a missing receipt, a coverage gap and more than two pages of samples',
      should: 'collapse only the highlights and keep trace history, search, counts and individual samples intact',
      actual: [
        highlights.events.map((e) => e.id),
        highlights.missingOutcomes,
        highlights.before,
        highlights.counts,
        highlights.total,
        highlights.counts.processes,
        highlights.counts.sockets,
        (await page({ trace })).events.map((e) => e.id),
        (await page({ q: 'Check target' })).events.map((e) => e.id),
        (await page({ category: 'denied' })).events.length,
        (await page({ category: 'gaps' })).events.length,
        raw.events.length,
        new Set([...first.events, ...next.events].map((e) => e.id)).size,
      ],
      expected: [
        [refusal.id, warning.id, unresolved.id, receipt.id],
        [unresolved.id],
        undefined,
        raw.counts,
        events.length,
        1,
        120,
        [receipt.id, dispatch.id, approval.id, review.id],
        [review.id],
        2,
        2,
        50,
        100,
      ],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})
test('A missing external receipt is distinct from a confirmed outcome or an in-flight action', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-activity-'))
  try {
    const attempt = { source: 'message', operation: 'send', status: 'started' } as const
    const complete = entry(at - 400000, attempt)
    const missing = entry(at - 200000, attempt)
    await persist(local, [
      complete,
      entry(at - 380000, { ...attempt, status: 'complete', evidence: 'confirmed', ref: complete.id }),
      missing,
      entry(at - 100, attempt),
    ])
    const page = await activityPage(local, 'UTC', activityQuery.parse({ category: 'uncertain' }), at)
    assert({
      given: 'a worker that stopped after dispatch and a live request',
      should: 'show only the older unresolved attempt for investigation',
      actual: [page.counts.uncertain, page.counts.sends, page.events.map((e) => e.id)],
      expected: [1, 1, [missing.id]],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})
test('Local network and action summaries use civil days, including a daylight saving change', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-activity-'))
  try {
    const records = [
      entry(midnight - 1, allowed.facts),
      socket(midnight - 1, 'curl'),
      entry(midnight, { ...allowed.facts, detail: 'Earlier sample' }),
      socket(midnight + 1, 'python'),
      socket(midnight + 2, 'python'),
      ...Array.from({ length: 3 }, () => entry(midnight + 3, { ...denied.facts, status: 'denied' })),
      entry(at - 9, decision(defaults, { ...flow, port: 80, host: 'example.org' }, 4).facts),
      entry(at - 8, { source: 'linux', status: 'warning' }),
      entry(at - 7, { source: 'message', status: 'complete', operation: 'send', evidence: 'confirmed' }),
      entry(at - 6, { source: 'message', status: 'failed', operation: 'send' }),
      entry(at - 5, { source: 'browser', status: 'complete', operation: 'signup', evidence: 'confirmed' }),
      entry(at - 4, { source: 'browser', status: 'started', operation: 'publish' }),
      entry(at - 3, { source: 'network', status: 'denied', detail: '203.0.113.7:443' }),
      entry(at - 2, { source: 'message', status: 'complete', detail: 'send · legacy' }),
    ]
    await persist(local, records)
    const page = (filters = {}) => activityPage(local, 'America/New_York', activityQuery.parse(filters), at)
    const report = await page()
    const d = report.destinations[0]
    const detail = await page({ endpoint: d.address })
    const week = await page({ period: 'week' })
    const earlier = await page({ q: 'legacy' })
    const repeated = await page({ network: 'repeated' })
    const firstSeen = await page({ network: 'hints' })
    const differentProcess = await page({ network: 'processes' })
    assert({
      given: 'a new hostname on another port and a known address with denials and a new process',
      should: 'filter destinations independently of the timeline and unfiltered period counts',
      actual: [
        repeated.destinations.map((x) => x.address),
        firstSeen.destinations.map((x) => x.address),
        differentProcess.destinations.map((x) => x.address),
        firstSeen.total,
        firstSeen.selectedCount,
      ],
      expected: [[d.address], ['TCP 203.0.113.7:80'], [d.address], 14, 1],
    })
    assert({
      given: 'a busy known endpoint, a new port, a different process and a legacy send without structured evidence',
      should: 'separate decisions from samples, compare with previous days and keep legacy details searchable',
      actual: [
        report.since,
        report.total,
        report.counts,
        d.allowed,
        d.denied,
        d.sockets,
        d.first,
        d.last,
        d.hints,
        d.newProcesses,
        report.unfamiliar,
        report.newNames,
        report.repeated,
        report.changedPairs,
        detail.events.length,
        detail.total,
        week.total,
        week.unfamiliar,
        earlier.events.length,
      ],
      expected: [
        midnight,
        14,
        {
          sends: 1,
          reads: 0,
          forms: 1,
          uncertain: 1,
          gaps: 1,
          findings: 0,
          allowed: 2,
          denied: 4,
          sockets: 2,
          processes: 0,
          ungrouped: 1,
        },
        1,
        3,
        2,
        midnight,
        midnight + 3,
        ['example.com'],
        ['python'],
        1,
        1,
        1,
        1,
        6,
        14,
        16,
        0,
        1,
      ],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})
test('Search, destination paging and event cursors are independent of the latest summary', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-activity-'))
  try {
    const records = Array.from({ length: 142 }, (_, i) =>
      entry(at - 200 + i, {
        ...decision(defaults, { ...flow, port: i + 1 }, 2).facts,
        detail: (i === 0 ? 'Early marker' : 'Traffic') + ' · ' + 'a'.repeat(450),
      }),
    )
    await persist(local, records)
    const page = (filters = {}) => activityPage(local, 'UTC', activityQuery.parse(filters), at)
    const first = await page()
    await persist(local, [...records, entry(at, allowed.facts)])
    const next = await page({ before: first.before, offset: first.groupSize })
    const marker = await page({ source: 'network', q: 'EARLY MARKER' })
    assert({
      given: 'a new event between requests and a partial final log line',
      should: 'find an event past the latest 80, page on IDs and keep group counts independent of search',
      actual: [
        first.events.length,
        next.events[0].id,
        next.offset,
        marker.events.map((e) => e.id),
        marker.destinationCount,
        activityQuery.safeParse({ trace: 'invalid' }).success,
        activityQuery.safeParse({ q: 'x'.repeat(201) }).success,
      ],
      expected: [50, records[91].id, 12, [records[0].id], 143, false, false],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})
