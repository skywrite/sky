import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { runExecutable } from '#lib/sys/executable.ts'
import { vmName, type machine } from './runtime.ts'

type VM = Pick<ReturnType<typeof machine>, 'command' | 'inspect'>

export async function stopMachine(vm: VM) {
  await vm.command(['stop', '--name', vmName], 90_000)
  const current = await vm.inspect()
  if (current?.state !== 'stopped')
    throw new Error('Sky couldn’t verify shutdown. Check the machine in SmolVM and retry.')
  return current
}

// SmolVM can lose the worker's PID and report "stopped" while the worker still owns
// the disks. Check the files themselves, even when the machine record is gone.
export async function verifyDisksClosed(state: string) {
  const files = await readdir(state, { recursive: true, withFileTypes: true })
  const disks = files.filter((file) => file.name.endsWith('.raw'))
  if (!disks.length) return
  if (disks.some((file) => !file.isFile())) throw new Error('Restore the original VM disk files and retry.')

  // lsof exits 1 even when just one of several files is closed. Include our own
  // open directory so a failed or empty scan can never count as a clean shutdown.
  // -w suppresses unrelated mount stat() warnings on stderr; -Fpft selects f
  // explicitly because lsof 4.94+ (Ubuntu 24.04) no longer auto-selects it.
  await using probe = await open(state, 'r')
  const lsof = process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof'
  const args = ['-wnP', '-Fpft', '-f', '--', state, ...disks.map((file) => join(file.parentPath, file.name))]
  let pid: string | undefined
  for (const pause of [0, 250, 500]) {
    if (pause) await delay(pause)
    const signal = AbortSignal.timeout(5000)
    const { code, stdout, stderr } = await runExecutable(lsof, args, { signal })
    const processes = stdout.split(/^p/m)
    const self = processes.find((entry) => entry.startsWith(process.pid + '\n'))
    if (signal.aborted || ![0, 1].includes(code) || stderr || !self?.includes('\nf' + probe.fd + '\ntDIR\n'))
      throw new Error('Sky couldn’t check the VM disks. Check that lsof can inspect open files and retry.')
    pid = processes.find((entry) => entry.includes('\ntREG\n'))?.split('\n')[0]
    if (!pid) return
  }
  throw new Error('Process ' + pid + ' still has a VM disk open. Wait for it to close and retry.')
}

export async function stopTemporaryMachine(vm: VM, state: string) {
  try {
    await stopMachine(vm)
    await verifyDisksClosed(state)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error('Sky kept the temporary VM at ' + state + ' because shutdown was unconfirmed. ' + reason, {
      cause: error,
    })
  }
}
