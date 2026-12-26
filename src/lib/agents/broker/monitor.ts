import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJson } from '#lib/jobs/files.ts'
import { isolatedWorkerEnv } from '#lib/jobs/mod.ts'
import { stateDir, vmName } from '../runtime.ts'
import type { Binding } from '../software/connection.ts'
import { endpoint } from './network.ts'
import type { Activity, ActivityFacts } from './protocol.ts'
import { directory, history, localOf, logEvent, now } from './state.ts'

export const beatFile = (local: string) => join(directory(local), 'monitor.json')
const matchWindow = 15000
// Reading a partial window could turn multiple candidates into a seemingly
// unique match. Omit the inference when telemetry is too busy or incomplete.
export async function recentDecisions(local: string, at: number) {
  const decisions: Activity[] = []
  let scanned = 0
  for await (const e of history(local)) {
    if (at - e.at >= matchWindow) break
    if (++scanned > 4096) return []
    if (e.source !== 'network' || e.at > at) continue
    if (e.status === 'warning' || (e.status === 'allowed' && !e.endpoint)) return []
    if (e.status === 'allowed') decisions.push(e)
  }
  return decisions
}
const samplePattern =
  /^\+(\d{1,10}) (\d{1,10}) (\d{1,10}) (\d{1,20}) ([a-zA-Z0-9_?. +-]{0,40})(?: \| (tcp|udp)6? ([0-9a-f:.]+):(\d{1,5}))?$/
export function processSample(row: string, network: Activity[], at: number) {
  const sample = samplePattern.exec(row)
  if (!sample) return
  const [, pid, parent, uid, start, name, transport, ip, port] = sample
  const remote = transport ? endpoint(ip, Number(port), transport === 'udp' ? 'udp' : 'tcp') : undefined
  if (transport && !remote) return
  // Only a possible association. Neither the name nor the guest's socket
  // table proves which process initiated a host connection.
  const matches =
    remote?.transport === 'tcp'
      ? network.filter(
          (x) =>
            x.source === 'network' &&
            x.status === 'allowed' &&
            x.endpoint?.transport === 'tcp' &&
            x.endpoint.ip === remote.ip &&
            x.endpoint.port === remote.port &&
            x.at <= at &&
            at - x.at < matchWindow,
        )
      : []
  const facts: ActivityFacts = {
    operation: remote ? 'socket' : 'process',
    evidence: 'reported',
    process: { pid: Number(pid), parent: Number(parent), uid: Number(uid), start, name },
    endpoint: remote,
    match: matches.length === 1 ? matches[0].id : undefined,
  }
  return {
    detail:
      name +
      (remote ? ' | ' + transport + ' ' + ip + ':' + port : '') +
      ' · PID ' +
      pid +
      ' · parent ' +
      parent +
      ' · UID ' +
      uid,
    facts,
  }
}
export async function monitor(
  binding: Binding,
  done: () => void,
  options?: { heartbeatTimeoutMs?: number; heartbeatCheckMs?: number },
) {
  const local = localOf(binding)
  const heartbeatTimeoutMs = options?.heartbeatTimeoutMs ?? 15000
  const heartbeatCheckMs = options?.heartbeatCheckMs ?? 5000
  const script = await readFile(new URL('./monitor.pl', import.meta.url), 'utf8')
  const proc = spawn(
    binding.binary,
    [
      '--state-dir',
      stateDir(binding.roots),
      'machine',
      'exec',
      '--name',
      vmName,
      '--stream',
      '--',
      '/usr/bin/env',
      '-i',
      'PATH=/usr/bin:/bin',
      '/usr/bin/perl',
      '-T',
      '-e',
      script,
    ],
    { env: isolatedWorkerEnv() },
  )
  let last = now(),
    sequence = 0,
    stopped = false,
    buffer = '',
    rows: string[] = []
  function stop() {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    proc.kill()
    done()
  }
  function fault() {
    if (stopped) return
    void logEvent(
      local,
      'linux',
      'warning',
      'Process monitor disconnected or missed a heartbeat. Coverage is incomplete.',
    ).catch(() => {})
    stop()
  }
  const timer = setInterval(() => {
    if (now() - last > heartbeatTimeoutMs) fault()
  }, heartbeatCheckMs)
  proc.on('error', fault)
  proc.once('exit', fault)
  proc.stderr.resume()
  proc.stdin.on('error', fault)
  async function consume(chunk: Buffer) {
    buffer += chunk.toString()
    if (buffer.length > 131072) return fault()
    let end = buffer.indexOf('\n')
    while (end >= 0 && !stopped) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      end = buffer.indexOf('\n')
      if (samplePattern.test(line) && rows.length < 256) {
        rows.push(line)
        continue
      }
      const beat = /^@(\d+) (\d+)$/.exec(line)
      if (!beat || Number(beat[1]) !== ++sequence) return fault()
      last = now()
      if (sequence === 1 || sequence % 10 === 0)
        await writeJson(beatFile(local), { at: last, sequence, registration: binding.registration })
      if (Number(beat[2]))
        await logEvent(local, 'linux', 'warning', 'Process sample truncated. Some events may be missing.')
      const network = rows.some((x) => x.includes(' | ')) ? await recentDecisions(local, last) : []
      for (const row of rows) {
        if (stopped) return
        const sample = processSample(row, network, last)
        if (!sample) return fault()
        await logEvent(local, 'linux', 'observed', sample.detail, sample.facts.match, sample.facts)
      }
      rows = []
    }
  }
  proc.stdout.on('data', (chunk: Buffer) => {
    proc.stdout.pause()
    void consume(chunk).then(() => proc.stdout.resume(), fault)
  })
  return stop
}
