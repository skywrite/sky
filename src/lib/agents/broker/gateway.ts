import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { isProcessAlive, readJson, writeJson } from '#lib/jobs/files.ts'
import { createHostResolver, decider, decision, resolveAllowedHosts } from './network.ts'
import { directory, logEvent, now, policy } from './state.ts'

// Detached from service reloads. Only the lifecycle worker can supply this
// launch's secret on stdin. No reusable interceptor token is stored on disk.
const input = createInterface({ input: process.stdin })
input.once('line', async (line) => {
  const { local, token, registration } = JSON.parse(line) as { local: string; token: string; registration: string }
  const inode = (await stat(local)).ino
  const file = join(directory(local), 'gateway.json')
  let machine: string | undefined
  let pid = 0
  let started = false
  let window = 0,
    count = 0
  // Hostname allowlist entries corroborate TLS SNI / HTTP Host prelude hints against host DNS.
  const resolveHost = createHostResolver()
  const server = decider(Buffer.from(token, 'hex'), async (flow) => {
    if (!machine) machine = flow.machine
    if (machine !== flow.machine || (await stat(local)).ino !== inode) return false
    const second = Math.floor(now() / 1000)
    if (window !== second) {
      count = 0
      window = second
    }
    if (++count > 120) {
      if (count === 121)
        await logEvent(
          local,
          'network',
          'warning',
          'Connection limit reached. Further requests this second were denied.',
          undefined,
          { operation: 'connection limit' },
        )
      return false
    }
    const { settings, version } = await policy(local, registration, true)
    const resolvedHosts = await resolveAllowedHosts(settings, flow, resolveHost)
    const { allowed, facts } = decision(settings, flow, version, resolvedHosts)
    await logEvent(
      local,
      'network',
      allowed ? 'allowed' : 'denied',
      flow.ip + ':' + flow.port + (flow.host ? ' · reported ' + flow.host : ''),
      undefined,
      facts,
    )
    return allowed
  })
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    if (address && typeof address !== 'string') process.stdout.write(String(address.port) + '\n')
  })
  const deadline = setTimeout(() => process.exit(1), 260_000)
  input.once('line', async (raw) => {
    const launch = JSON.parse(raw)
    if (
      !Number.isSafeInteger(launch.pid) ||
      launch.pid <= 0 ||
      (machine && launch.machine && machine !== launch.machine)
    )
      process.exit(1)
    machine = launch.machine || machine
    pid = launch.pid
    const data = { pid, worker: process.pid, registration }
    await writeJson(file, data)
    started = true
    clearTimeout(deadline)
    process.stdout.write('ready\n')
    setInterval(async () => {
      try {
        if (
          !isProcessAlive(pid) ||
          (await stat(local)).ino !== inode ||
          (await readJson<typeof data>(file))?.worker !== process.pid
        )
          process.exit(0)
      } catch {
        process.exit(0)
      }
    }, 2500)
  })
  input.on('close', () => {
    if (!started) process.exit(1)
  })
})
