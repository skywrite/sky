import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWrite } from '#lib/jobs/files.ts'
import { vmName, type machine } from '../runtime.ts'
import { captureTools, restoreTools } from '../software/flox.ts'
import type { PackageVersion } from '../software/policy.ts'

type VM = Pick<ReturnType<typeof machine>, 'command'>

const timeout = 920_000
async function execute(vm: VM, user: 'root' | 'sky', script: string, ...args: string[]) {
  const env =
    user === 'sky' ? ['HOME=/home/sky', 'PATH=/usr/bin:/bin'] : ['HOME=/root', 'PATH=/usr/sbin:/usr/bin:/sbin:/bin']
  return vm.command(
    [
      'exec',
      '--name',
      vmName,
      '--workdir',
      '/',
      '--user',
      user,
      '--timeout',
      '15m',
      '--',
      '/usr/bin/env',
      '-i',
      ...env,
      'USER=' + user,
      '/bin/bash',
      '-euc',
      script,
      'sky-beam',
      ...args,
    ],
    timeout,
  )
}

export async function flush(vm: VM) {
  await execute(
    vm,
    'sky',
    `exec 8</etc/sky-agent.conf
flock -n 8 || { echo 'An assignment is running. Retry Beam when it finishes.' >&2; exit 1; }
sync
# Inherit fd 8 across the host's stop call. A host crash releases the lock after two minutes.
sleep 120 </dev/null >/dev/null 2>&1 &`,
  )
}

async function staging(vm: VM) {
  const result = await execute(
    vm,
    'root',
    `uid=$(id -u sky)
[ "$uid" -ne 0 ] && [ ! -L /home/sky ] || exit 1
work=$(mktemp -d /home/sky-beam.XXXXXXXXXX)
chown sky:sky "$work"
echo "$uid $work"`,
  )
  const [uid, dir] = z
    .tuple([z.string().regex(/^[1-9]\d*$/), z.string().regex(/^\/home\/sky-beam\.[A-Za-z0-9]{10}$/)])
    .parse(result.trim().split(' '))
  const script = await readFile(new URL('./home.sh', import.meta.url), 'utf8')
  return {
    uid,
    dir,
    archive: vmName + ':' + dir + '/home.tar',
    home: (step: string, ...args: string[]) => execute(vm, 'sky', script, step, dir, ...args),
  }
}

export async function saveGuest(vm: VM, local: string, payload: string, tools: PackageVersion[] = []) {
  const active = await execute(vm, 'root', 'if [ -L /var/lib/sky-flox/current ]; then echo active; fi')
  const saved = active.trim() ? await captureTools(vm, local) : null
  if (!saved && tools.length)
    throw new Error('The portable tools are missing. Run Check portable tools before beaming.')
  if (saved) {
    await atomicWrite(join(payload, 'manifest.toml'), saved.manifest)
    await atomicWrite(join(payload, 'manifest.lock'), saved.lock)
  }
  const guest = await staging(vm)
  const digest = (await guest.home('save')).trim()
  const file = join(payload, 'home.tar')
  await vm.command(['cp', guest.archive, file], timeout)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('hex') !== digest) throw new Error('The guest home changed in transit. Retry Beam.')
  return { home: digest, lock: saved?.digest }
}

export async function restoreGuest(vm: VM, dir: string, files: Awaited<ReturnType<typeof saveGuest>>) {
  const guest = await staging(vm)
  await vm.command(['cp', '--uid', guest.uid, '--mode', '600', join(dir, 'home.tar'), guest.archive], timeout)
  await guest.home('restore', files.home)
  await execute(vm, 'root', 'rmdir -- "$1"', guest.dir)
  if (files.lock) return restoreTools(vm, dir, files.lock)
  await execute(
    vm,
    'root',
    '[ ! -L /var/lib/sky-flox/current ] || { echo "The destination still has an older Flox environment. Use --to local." >&2; exit 1; }',
  )
  return []
}
