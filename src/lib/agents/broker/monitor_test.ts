import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import type { Binding } from '../software/connection.ts'
import { beatFile, monitor, processSample, recentDecisions } from './monitor.ts'
import { decision, endpoint } from './network.ts'
import type { Activity } from './protocol.ts'
import { defaults, directory, logEvent, recent } from './state.ts'

const at = Instant.from('2026-04-12T12:00:00Z').epochMilliseconds
const tcpEndpoint = endpoint('93.184.216.34', 443, 'tcp', 'example.com')!

function makeEvent(when: number, fields: Partial<Activity> = {}): Activity {
  return {
    id: randomUUID(),
    at: when,
    source: 'network',
    status: 'allowed',
    detail: '93.184.216.34:443',
    endpoint: tcpEndpoint,
    ...fields,
  }
}

async function persist(local: string, events: Activity[]) {
  const dir = join(directory(local), 'activity')
  await mkdir(dir, { recursive: true })
  const byDay = new Map<number, string[]>()
  for (const event of events) {
    const day = Math.floor(event.at / 86_400_000)
    if (!byDay.has(day)) byDay.set(day, [])
    byDay.get(day)!.push(JSON.stringify(event))
  }
  for (const [day, lines] of byDay) {
    await writeFile(join(dir, `${day}.jsonl`), lines.join('\n') + '\n')
  }
}

async function makeShimBinding(scriptBody: string) {
  const root = await mkdtemp(join(tmpdir(), 'sky-monitor-test-'))
  const local = join(root, 'agents', 'atlas')
  const shim = join(root, 'mock-smolvm')
  await mkdir(local, { recursive: true })
  await writeFile(shim, `#!/bin/sh\n${scriptBody}\n`, { mode: 0o700 })
  const binding: Binding = {
    binary: shim,
    key: 'atlas',
    registration: 'reg-atlas-1',
    owner: root,
    roots: {
      DIR_BASE: join(root, 'notes'),
      DIR_USER_DATA: join(root, 'data'),
      DIR_SKY_LOCAL: local,
    },
  }
  return {
    root,
    local,
    binding,
    close: () => rm(root, { recursive: true, force: true }),
  }
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 4000) {
  const deadline = Bun.nanoseconds() + timeoutMs * 1_000_000
  while (!(await predicate()) && Bun.nanoseconds() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

test('processSample parses process and socket rows and links only a single recent allowed TCP decision', () => {
  const allowed = makeEvent(at - 2000)
  const denied = makeEvent(at - 1000, { status: 'denied' })
  const future = makeEvent(at + 1000)
  const expired = makeEvent(at - 15000)
  const v6 = makeEvent(at - 500, { endpoint: endpoint('2001:4860:4860:0000:0000:0000:0000:8888', 443, 'tcp') })

  const procOnly = processSample('+120 1 1000 54321 bun', [allowed], at)
  const tcpMatched = processSample('+121 120 1000 54322 curl | tcp 93.184.216.34:443', [allowed], at)
  const tcpAmbiguous = processSample(
    '+121 120 1000 54322 curl | tcp 93.184.216.34:443',
    [allowed, makeEvent(at - 500)],
    at,
  )
  const tcpDenied = processSample('+121 120 1000 54322 curl | tcp 93.184.216.34:443', [denied], at)
  const tcpExpired = processSample('+121 120 1000 54322 curl | tcp 93.184.216.34:443', [expired], at)
  const tcpFuture = processSample('+121 120 1000 54322 curl | tcp 93.184.216.34:443', [future], at)
  const udpSample = processSample('+122 1 1000 54323 dig | udp 93.184.216.34:443', [allowed], at)
  const v6Sample = processSample('+123 1 1000 54324 curl | tcp6 2001:4860:4860::8888:443', [v6], at)

  const invalid = [
    'not-a-sample',
    '+120 1 1000 54321 ' + 'a'.repeat(41),
    '+120 1 1000 54321 curl | tcp 93.184.216.34:0',
    '+120 1 1000 54321 curl | tcp 93.184.216.34:70000',
    '+120 1 1000 54321 curl | tcp not-an-ip:443',
    '+120 1 1000 54321 curl | tcp 93.184.216.34:443 extra',
  ].map((row) => processSample(row, [allowed], at))

  assert({
    given: 'valid process, TCP, UDP, and IPv6 rows alongside malformed samples and non-matching decisions',
    should: 'extract structured facts and match only one unambiguous recent allowed TCP decision',
    actual: {
      procOnly: [procOnly?.facts.operation, procOnly?.facts.endpoint, procOnly?.facts.match, procOnly?.facts.process],
      tcpMatched: [tcpMatched?.facts.operation, tcpMatched?.facts.match, tcpMatched?.facts.evidence],
      noMatches: [
        tcpAmbiguous?.facts.match,
        tcpDenied?.facts.match,
        tcpExpired?.facts.match,
        tcpFuture?.facts.match,
        udpSample?.facts.match,
      ],
      v6Match: v6Sample?.facts.match,
      invalidAllUndefined: invalid.every((item) => item === undefined),
    },
    expected: {
      procOnly: ['process', undefined, undefined, { pid: 120, parent: 1, uid: 1000, start: '54321', name: 'bun' }],
      tcpMatched: ['socket', allowed.id, 'reported'],
      noMatches: [undefined, undefined, undefined, undefined, undefined],
      v6Match: v6.id,
      invalidAllUndefined: true,
    },
  })
})

test('recentDecisions enforces the 15s window and omits inference on warnings, legacy rows, or busy telemetry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-monitor-decisions-'))
  try {
    const localNormal = join(dir, 'normal')
    const inWindow = makeEvent(at - 3000)
    const outsideWindow = makeEvent(at - 15000)
    const future = makeEvent(at + 1000)
    const denied = makeEvent(at - 1000, { status: 'denied' })
    const nonNetwork = makeEvent(at - 500, { source: 'linux', status: 'observed' })
    await persist(localNormal, [outsideWindow, inWindow, denied, nonNetwork, future])
    const normal = await recentDecisions(localNormal, at)

    const localWarn = join(dir, 'warn')
    await persist(localWarn, [inWindow, makeEvent(at - 1000, { status: 'warning', endpoint: undefined })])
    const withWarning = await recentDecisions(localWarn, at)

    const localLegacy = join(dir, 'legacy')
    await persist(localLegacy, [inWindow, makeEvent(at - 1000, { endpoint: undefined })])
    const withLegacy = await recentDecisions(localLegacy, at)

    const localBusy = join(dir, 'busy')
    const noise = Array.from({ length: 4097 }, (_, i) =>
      makeEvent(at - 4097 + i, { source: 'linux', status: 'observed', endpoint: undefined }),
    )
    await persist(localBusy, [inWindow, ...noise])
    const whenBusy = await recentDecisions(localBusy, at)

    assert({
      given: 'normal history, a network warning, an endpoint-less legacy allow, and >4096 events in the window',
      should: 'return only in-window allowed decisions normally and fail safe to empty when telemetry is incomplete',
      actual: [normal.map((e) => e.id), withWarning.length, withLegacy.length, whenBusy.length],
      expected: [[inWindow.id], 0, 0, 0],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('monitor records samples, matches recent decisions, logs truncation warnings, and faults on sequence gaps', async () => {
  const f = await makeShimBinding(`
    printf '+42 1 1000 99 curl | tcp 93.184.216.34:443\\n'
    printf '@1 0\\n'
    printf '+43 1 1000 100 bun\\n'
    printf '@2 4\\n'
    printf '@4 0\\n'
    sleep 5
  `)
  try {
    const netDecision = decision(defaults, { machine: 'm1', ip: '93.184.216.34', port: 443, host: 'example.com' }, 1)
    const logged = await logEvent(f.local, 'network', 'allowed', '93.184.216.34:443', undefined, netDecision.facts)
    let finished = false
    const stop = await monitor(f.binding, () => {
      finished = true
    })
    try {
      await waitFor(async () => {
        if (!finished) return false
        const current = await recent(f.local, 20)
        return current.some((e) => e.source === 'linux' && e.status === 'warning' && e.detail.includes('heartbeat'))
      })
      const beat = JSON.parse(await readFile(beatFile(f.local), 'utf8')) as { sequence: number; registration: string }
      const events = await recent(f.local, 20)
      const curlEvent = events.find(
        (e) => e.source === 'linux' && e.status === 'observed' && e.process?.name === 'curl',
      )
      const bunEvent = events.find((e) => e.source === 'linux' && e.status === 'observed' && e.process?.name === 'bun')
      const truncated = events.find(
        (e) => e.source === 'linux' && e.status === 'warning' && e.detail.includes('truncated'),
      )
      const fault = events.find((e) => e.source === 'linux' && e.status === 'warning' && e.detail.includes('heartbeat'))
      assert({
        given: 'a valid beat, a truncated beat (@2 4), and a sequence gap (@4 after @2)',
        should: 'persist beat 1, match the TCP socket, warn on truncation, and fault on the sequence gap',
        actual: {
          finished,
          beatSequence: beat.sequence,
          beatRegistration: beat.registration,
          curlMatched: curlEvent?.ref === logged.id && curlEvent?.match === logged.id,
          bunObserved: bunEvent?.operation === 'process',
          warnedTruncated: Boolean(truncated),
          faultedGap: Boolean(fault),
        },
        expected: {
          finished: true,
          beatSequence: 1,
          beatRegistration: 'reg-atlas-1',
          curlMatched: true,
          bunObserved: true,
          warnedTruncated: true,
          faultedGap: true,
        },
      })
    } finally {
      stop()
    }
  } finally {
    await f.close()
  }
})

test('monitor faults on a missed heartbeat and exits cleanly on explicit stop', async () => {
  const silent = await makeShimBinding(`
    printf '@1 0\\n'
    sleep 5
  `)
  const clean = await makeShimBinding(`
    printf '@1 0\\n'
    sleep 5
  `)
  try {
    let missedDone = false
    const stopSilent = await monitor(
      silent.binding,
      () => {
        missedDone = true
      },
      { heartbeatTimeoutMs: 120, heartbeatCheckMs: 30 },
    )
    try {
      await waitFor(async () => {
        if (!missedDone) return false
        const current = await recent(silent.local, 10)
        return current.some(
          (e) => e.source === 'linux' && e.status === 'warning' && e.detail.includes('missed a heartbeat'),
        )
      }, 3000)
      const events = await recent(silent.local, 10)
      const missedWarning = events.find(
        (e) => e.source === 'linux' && e.status === 'warning' && e.detail.includes('missed a heartbeat'),
      )

      let cleanDone = false
      const stopClean = await monitor(
        clean.binding,
        () => {
          cleanDone = true
        },
        { heartbeatTimeoutMs: 5000, heartbeatCheckMs: 500 },
      )
      await waitFor(() => false, 80)
      stopClean()
      const cleanEvents = await recent(clean.local, 10)
      const cleanWarnings = cleanEvents.filter((e) => e.source === 'linux' && e.status === 'warning')

      assert({
        given: 'a stream that stalls past the heartbeat timeout and another stopped intentionally',
        should: 'log a missed-heartbeat warning only for the stalled stream and call done for both',
        actual: [missedDone, Boolean(missedWarning), cleanDone, cleanWarnings.length],
        expected: [true, true, true, 0],
      })
    } finally {
      stopSilent()
    }
  } finally {
    await Promise.all([silent.close(), clean.close()])
  }
})
