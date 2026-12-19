import { spawn } from 'node:child_process'
import { env } from '#shared/sys/mod.ts'
import { stateDir, vmName, type Roots } from './runtime.ts'

// The owner selects the machine and injects an unprivileged guest listener through SmolVM.
// Its standard streams are the only route back. No host listener, token or additional mount.
export function guestRelay(binary: string, roots: Roots, script: string) {
  return spawn(
    binary,
    [
      '--state-dir',
      stateDir(roots),
      'machine',
      'exec',
      '--name',
      vmName,
      '-i',
      '--stream',
      '--user',
      'sky',
      '--env',
      'HOME=/home/sky',
      '--',
      '/home/sky/.bun/bin/bun',
      '--no-env-file',
      '-e',
      script,
    ],
    { env: { HOME: env.get('HOME'), PATH: env.get('PATH'), TMPDIR: env.get('TMPDIR') } },
  )
}
