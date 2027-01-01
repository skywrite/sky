import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { connect } from '#lib/agents/inference/channel.ts'
import { findSmolvm, smolvm, vmName } from '#lib/agents/runtime.ts'
import { stopTemporaryMachine } from '#lib/agents/shutdown.ts'
import type { TerminalHarness } from '#lib/agents/terminal/mod.ts'
import { terminalResult } from '#lib/agents/terminal/outcome.ts'
import { runExecutable } from '#lib/sys/executable.ts'
import { getProfile, roleProfile } from '#shared/ai/models.ts'

const reply = z.object({
  result: terminalResult,
  usage: z.object({ tokens: z.number().nonnegative(), estimatedUSD: z.number().nonnegative() }),
})

/** One fresh Sky base image per case. Copy only generated inputs. No mounts, forwarded ports or guest network. */
export async function withEvaluationVM<T>(
  image: string,
  input: string,
  evaluate: (run: TerminalHarness) => Promise<T>,
) {
  const binary = await findSmolvm()
  if (!binary) throw new Error('Install SmolVM to run the migration comparison.')
  const { provider, model } = getProfile(roleProfile('reasoning'))
  if (!['anthropic', 'openai', 'gemini'].includes(provider)) throw new Error('Choose a supported Reasoning model.')
  const root = await mkdtemp(join(tmpdir(), 'sky-assignment-eval-'))
  const roots = { DIR_SKY_LOCAL: root, DIR_USER_DATA: root, DIR_BASE: root }
  const state = join(root, 'vm')
  const vm = smolvm(binary, state)
  const bundle = join(root, 'worker.js')
  const guest = '/home/sky/atlas'
  let requests = 0
  let tokens = 0
  let estimatedUSD = 0
  let startAttempted = false
  try {
    const script = fileURLToPath(new URL('./assignmentGuest.ts', import.meta.url))
    const build = await runExecutable(process.execPath, ['build', '--target=bun', script, '--outfile=' + bundle])
    if (!build.success) throw new Error('Cannot bundle the guest worker. ' + build.stderr.slice(-400))
    await mkdir(state)
    await vm.command(
      [
        'create',
        '--name',
        vmName,
        '--from',
        image,
        '--cpus',
        '2',
        '--mem',
        '3072',
        '--storage',
        '10',
        '--overlay',
        '6',
        '--no-workspace',
        '--net-backend',
        'virtio-net',
        '--deny-cidr',
        '0.0.0.0/0',
        '--deny-cidr',
        '::/0',
        '--',
        '/bin/sleep',
        'infinity',
      ],
      120000,
    )
    startAttempted = true
    await vm.command(['start', '--name', vmName], 120000)
    const machine = await vm.inspect()
    if (!machine || machine.shared_folders.length || machine.port_mappings.length || machine.credentials?.length)
      throw new Error('This test requires an isolated base image.')
    const exec = ['exec', '--name', vmName]
    await vm.command(['cp', bundle, vmName + ':/tmp/worker.js'])
    await vm.command(['cp', input, vmName + ':' + guest])
    await vm.command([...exec, '--', 'mkdir', '-p', '/home/sky/.sky'])
    await vm.command([...exec, '--', 'chown', '-R', 'sky:sky', guest, '/home/sky/.sky'])
    // Compare the supplied exercise files on both sides of execution. Git's local stat cache may change.
    const inventory = () =>
      vm.command([
        ...exec,
        '--user',
        'sky',
        '--workdir',
        guest,
        '--',
        'bash',
        '-euo',
        'pipefail',
        '-c',
        'tar --sort=name --exclude=./app/.git -cf - . | sha256sum',
      ])
    const before = await inventory()
    const channel = await connect(
      binary,
      roots,
      async (p, m, imageCall) => !imageCall && p === provider && m === model && ++requests <= 32,
      () => {},
      () => () => {},
    )
    try {
      for (let n = 0; n < 100 && !channel.ready(); n++) await delay(100)
      if (!channel.ready()) throw new Error('The VM inference channel did not start.')
      const result = await evaluate(async (mission, signal) => {
        signal.throwIfAborted()
        const stop = () => channel.stop()
        signal.addEventListener('abort', stop, { once: true })
        try {
          // Drop networking again inside Linux, even if the image inherited a network interface.
          const output = await vm.command(
            [
              ...exec,
              '--timeout',
              '200s',
              '--',
              '/usr/bin/unshare',
              '--net',
              '--',
              '/usr/sbin/runuser',
              '-u',
              'sky',
              '--',
              'env',
              'HOME=/home/sky',
              'PATH=/home/sky/.bun/bin:/usr/local/bin:/usr/bin:/bin',
              '/home/sky/.bun/bin/bun',
              '--no-env-file',
              '/tmp/worker.js',
              JSON.stringify({ provider, model, mission }),
            ],
            210000,
          )
          const response = reply.parse(JSON.parse(output))
          tokens += response.usage.tokens
          estimatedUSD += response.usage.estimatedUSD
          return response.result
        } finally {
          signal.removeEventListener('abort', stop)
        }
      })
      if ((await inventory()) !== before) throw new Error('The agent changed read-only evaluation inputs.')
      return { result, pi: { requests, model, tokens, estimatedUSD } }
    } finally {
      channel.stop()
    }
  } finally {
    if (startAttempted) await stopTemporaryMachine(vm, state)
    await rm(root, { recursive: true, force: true })
  }
}
