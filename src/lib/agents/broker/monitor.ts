import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJson } from '#lib/jobs/files.ts'
import { isolatedWorkerEnv } from '#lib/jobs/mod.ts'
import { stateDir, vmName } from '../runtime.ts'
import type { Binding } from '../software/connection.ts'
import { directory, localOf, logEvent, now, recent } from './state.ts'

export const beatFile = (local: string) => join(directory(local), 'monitor.json')
export async function monitor(binding: Binding, done: () => void) {
  const local = localOf(binding)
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
    if (now() - last > 15000) fault()
  }, 5000)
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
      if (
        /^\+\d+ \d+ \d+ \d+ [a-zA-Z0-9_?. +|-]{0,40}(?: (?:tcp|udp)6? [0-9a-f:.]+)?$/.test(line) &&
        rows.length < 256
      ) {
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
      const network = rows.some((x) => x.includes(' | ')) ? await recent(local, 100) : []
      for (const row of rows) {
        if (stopped) return
        const [, pid, parent, uid, , name] = row.match(/^\+(\d+) (\d+) (\d+) (\d+) (.*)$/)!
        const remote = name.split(' | ')[1]?.split(' ')[1]
        const match =
          remote &&
          network.find((x) => x.source === 'network' && x.detail.split(' ')[0] === remote && last - x.at < 15000)
        await logEvent(
          local,
          'linux',
          'observed',
          name + ' · PID ' + pid + ' · parent ' + parent + ' · UID ' + uid + (match ? ' · recent host flow' : ''),
          match ? match.id : undefined,
        )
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
