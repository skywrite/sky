import { lstat, readFile, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import type { agentRoots } from '#config'
import { resolveExecutablePath, runExecutable } from '#lib/sys/executable.ts'
import type { AgentIdentity } from '#shared/config/types.ts'
import { plans, resources, sameMachine, type Resources, type MachineSample } from './resources.ts'
import type { AgentAction } from './types.ts'

export type Roots = ReturnType<typeof agentRoots>
export interface Operation {
  resources?: Resources
  registration?: string
  /** A watchdog request applies only to the guest boot that made it. */
  recoverBoot?: string
  portrait?: boolean
  appearance?: string
  action: AgentAction
  roots: Roots
  port: number
  timezone: string
  agent: AgentIdentity
}

export async function findSmolvm() {
  return resolveExecutablePath('smolvm')
}

export async function checkFolder(dir: string) {
  if (!(await lstat(dir)).isDirectory())
    throw new Error('An agent folder is no longer a regular directory. Restore the original folder before starting.')
}

/** Only the two private subdirectories may reach virtiofs. Never follow a replaced agent folder. */
export async function mountPaths(roots: Roots) {
  return Promise.all(
    [roots.DIR_BASE, roots.DIR_USER_DATA].map(async (dir) => {
      await checkFolder(path.dirname(dir))
      await checkFolder(dir)
      const resolved = await realpath(dir)
      if (resolved.includes(':')) throw new Error('SmolVM cannot mount an agent folder with a colon in its path.')
      return resolved
    }),
  )
}

export const guestPort = 18332
export const vmName = 'sky-agent'
export const stateDir = (roots: Roots) => path.join(roots.DIR_SKY_LOCAL, 'vm')
export const pendingBeamFile = (roots: Roots) => path.join(roots.DIR_SKY_LOCAL, 'beam', 'pending.json')
export const stageFile = (roots: Roots) => path.join(roots.DIR_SKY_LOCAL, 'stage.json')

/** Image builders never get an agent's mounts, forwarded ports or identity. */
export function machineArgs(pack?: string, sizing: Resources = plans.Standard.machine) {
  return [
    'create',
    '--name',
    vmName,
    ...(pack ? ['--from', pack] : ['--image', 'ubuntu:24.04']),
    ...sizeArgs(sizing),
    '--net-backend',
    'virtio-net',
    '--block-private',
    '--no-workspace',
  ]
}

export const bootCommand = [
  '/bin/sh',
  '-c',
  'if [ -x /usr/local/bin/sky-boot ]; then exec /usr/local/bin/sky-boot; else exec sleep infinity; fi',
]

export function createArgs(
  port: number,
  [notebook, data]: string[],
  pack: string,
  sizing?: Resources,
  command = bootCommand,
) {
  return [
    ...machineArgs(pack, sizing),
    '--volume',
    notebook + ':/home/sky/Sky:rw',
    '--volume',
    data + ':/home/sky/Sky-Data:rw',
    '--port',
    port + ':' + guestPort,
    '--',
    ...command,
  ]
}

export function sizeArgs(sizing: Resources) {
  const { cpus, memory, storage, overlay } = resources.parse(sizing)
  return ['--cpus', String(cpus), '--mem', String(memory), '--storage', String(storage), '--overlay', String(overlay)]
}

export function actualResources(vm: MachineInfo): Resources | undefined {
  const { cpus, memory_mib: memory, storage_gb: storage, overlay_gb: overlay } = vm
  if (!cpus || !memory || !storage || !overlay) return
  return { cpus, memory, storage, overlay }
}

export function resizeNeeded(current: MachineInfo, requested: Resources) {
  const actual = actualResources(current)
  if (!actual) throw new Error('SmolVM could not report the current disk sizes. Check the machine before resizing.')
  if (requested.storage < actual.storage || requested.overlay < actual.overlay)
    throw new Error('SmolVM disks can only grow. Keep at least the current storage and overlay sizes.')
  return !sameMachine(actual, requested)
}

export function updateArgs(current: MachineInfo, requested: Resources) {
  if (!resizeNeeded(current, requested)) return
  if (!['stopped', 'created'].includes(current.state))
    throw new Error('Stop the agent before applying new machine resources.')
  return ['update', '--name', vmName, ...sizeArgs(requested)]
}

export async function sampleMachine(command: ReturnType<typeof machine>['command']): Promise<MachineSample> {
  const [stats, df] = await Promise.all([
    command(['stats', '--name', vmName, '--json'], 5000),
    command(['exec', '--name', vmName, '--user', 'sky', '--', 'df', '-Pk', '/'], 5000).catch(() => ''),
  ])
  const { cpu_percent, memory } = JSON.parse(stats)
  // Some SmolVM backends return null for CPU. Sample Linux counters over a short interval in that case.
  const cpu = Number.isFinite(cpu_percent) ? Math.round(cpu_percent) : await sampleCpu(command).catch(() => undefined)
  const disk = /\s(\d+)\s+(\d+)\s+\d+\s+\d+%\s+\/$/.exec(df.trim())
  return {
    ...(cpu !== undefined && { cpu }),
    ...(Number.isFinite(memory?.used_bytes) && { usedMiB: Math.round(memory.used_bytes / 1024 ** 2) }),
    ...(disk && { diskTotalGiB: Number(disk[1]) / 1024 ** 2, diskUsedGiB: Number(disk[2]) / 1024 ** 2 }),
  }
}

async function sampleCpu(command: ReturnType<typeof machine>['command']) {
  const ticks = await command(
    [
      'exec',
      '--name',
      vmName,
      '--user',
      'sky',
      '--',
      '/bin/sh',
      '-c',
      "head -1 /proc/stat; sleep 0.25; head -1 /proc/stat; grep -c '^cpu[0-9]' /proc/stat",
    ],
    5000,
  )
  const [first, second, count] = ticks.trim().split('\n')
  const counters = (line: string) => line.trim().split(/\s+/).slice(1, 9).map(Number)
  const start = counters(first)
  const delta = counters(second).map((n, i) => n - start[i])
  const total = delta.reduce((a, b) => a + b, 0)
  const busy = total - delta[3] - delta[4]
  const percent = (100 * Number(count) * busy) / total
  if (Number.isFinite(percent) && percent >= 0 && percent <= 3200) return Math.round(percent)
}

export interface MachineInfo {
  cmd?: string[]
  entrypoint?: string[]
  cpus?: number
  memory_mib?: number
  storage_gb?: number
  overlay_gb?: number
  pid?: number
  mediation_machine_id?: string
  credentials?: { name: string }[]
  name: string
  state: string
  port_mappings: { host: number; guest: number }[]
  shared_folders: { host: string; guest: string; mode: string }[]
}

export function checkMachine(current: MachineInfo, port: number, mounts: string[]) {
  const ports = current.port_mappings
  if (ports.length !== 1 || ports[0]?.host !== port || ports[0]?.guest !== guestPort)
    throw new Error('The saved machine has different port mappings. Restore its original port before starting.')
  const shares = current.shared_folders
  if (
    shares.length !== 2 ||
    !['/home/sky/Sky', '/home/sky/Sky-Data'].every((guest, i) =>
      shares.some((f) => f.guest === guest && f.host === mounts[i] && f.mode === 'rw'),
    )
  )
    throw new Error('The workspace folders have changed. Restore the original agent folders before starting.')
}

export function smolvm(binary: string, dir: string) {
  const run = async (args: string[], timeout = 30_000) => {
    const result = await runExecutable(binary, ['--state-dir', dir, ...args], {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    })
    if (!result.success) {
      const detail = (result.stderr.trim() || result.stdout.trim())
        .split('\n')
        .filter(Boolean)
        .slice(-3)
        .join(' ')
        .slice(-450)
      throw new Error(detail || 'SmolVM did not finish. Check available disk space and retry.')
    }
    return result.stdout
  }
  const command = (args: string[], timeout?: number) => run(['machine', ...args], timeout)
  return {
    run,
    command,
    async inspect() {
      await checkFolder(dir)
      const machines: MachineInfo[] = JSON.parse(await command(['ls', '--json']))
      if (machines.some((x) => x.name !== vmName) || machines.length > 1)
        throw new Error('The agent’s private state directory contains another virtual machine.')
      return machines.at(0)
    },
    async install(step: string, timezone: string, agent?: AgentIdentity, extra?: string) {
      const script = await readFile(new URL('./guest.sh', import.meta.url), 'utf8')
      const args = [
        'exec',
        '--name',
        vmName,
        '--timeout',
        '18m',
        '--',
        '/bin/bash',
        '-euc',
        script,
        'sky-setup',
        step,
        timezone,
      ]
      // Pass data as an argument, never as part of the shell program or a new mount.
      if (agent) {
        const {
          name,
          role,
          folder,
          work,
          workPolicy,
          harness,
          codexModel,
          codingModel,
          useForReasoning,
          hidePortrait,
        } = agent
        args.push(
          JSON.stringify({
            name,
            role,
            folder,
            work,
            workPolicy,
            harness,
            codexModel,
            codingModel,
            useForReasoning,
            hidePortrait,
          }),
        )
      } else if (extra) args.push(extra)
      await command(args, 1_100_000)
    },
  }
}

export function machine(binary: string, roots: Roots) {
  const { command, inspect, install } = smolvm(binary, stateDir(roots))
  return { command, inspect, install }
}

export async function runningMachine({ roots, port }: Pick<Operation, 'roots' | 'port'>) {
  const binary = await findSmolvm()
  if (!binary) throw new Error('Install SmolVM on the host, then retry.')
  await checkFolder(path.dirname(roots.DIR_SKY_LOCAL))
  await checkFolder(roots.DIR_SKY_LOCAL)
  const vm = machine(binary, roots)
  const current = await vm.inspect()
  if (current?.state !== 'running') throw new Error('Start this agent to resume setup.')
  checkMachine(current, port, await mountPaths(roots))
  return vm
}

export async function health(port: number) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/health', {
      signal: AbortSignal.timeout(2500),
      redirect: 'error',
    })
    const result = (await response.json()) as { status?: string }
    if (response.ok && result.status === 'healthy') return 'running'
    if (response.status === 503 && result.status === 'degraded') return 'degraded'
  } catch {
    // The forwarded port comes up before the service.
  }
  return null
}
