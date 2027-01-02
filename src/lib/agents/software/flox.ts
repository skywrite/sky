import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWrite } from '#lib/jobs/files.ts'
import { vmName, type smolvm } from '../runtime.ts'
import { reviewReason, toolName, type PackageVersion } from './policy.ts'
import { remember, type Task, type Result } from './state.ts'

type Machine = Pick<ReturnType<typeof smolvm>, 'command'>
const home = '/var/lib/sky-flox'
const systems = ['aarch64-linux', 'x86_64-linux'] as const
const nixpkgs = 'github:NixOS/nixpkgs/nixos-26.11#'
const clean = ['/usr/bin/env', '-i']
const rootEnv = [...clean, 'HOME=/root', 'USER=root', 'PATH=/usr/sbin:/usr/bin:/sbin:/bin']
const exec = ['exec', '--name', vmName, '--workdir', '/', '--timeout', '15m']

// The host supplies all privileged code. Never activate a guest-owned environment as root.
export async function prepareFlox(vm: Machine, step: 'image' | 'migrate') {
  const setup = await readFile(new URL('./floxSetup.sh', import.meta.url), 'utf8')
  const state = await vm.command(
    [...exec, '--user', 'root', '--', ...rootEnv, '/bin/bash', '-euc', setup, 'sky-tools', step],
    920_000,
  )
  if (state.trim() === 'start') {
    // Running supervisors have not read the new program yet. At the next boot
    // Supervisor starts it before the service, with the same clean environment.
    await vm.command([
      'exec',
      '--name',
      vmName,
      '--user',
      'root',
      '--workdir',
      '/',
      '--detach',
      '--',
      ...rootEnv,
      '/opt/sky-nix/bin/nix-daemon',
      '--daemon',
    ])
  }
}

function manifestFor(names: string[]) {
  return [
    'schema-version = "1.19.0"',
    '[options]',
    'systems = ' + JSON.stringify(systems),
    '[install]',
    ...names.map((name) => JSON.stringify(toolName.parse(name)) + '.flake = ' + JSON.stringify(nixpkgs + name)),
    '',
  ].join('\n')
}

const lock = z.object({
  'lockfile-version': z.literal(1),
  manifest: z.object({
    install: z.record(toolName, z.object({ flake: z.string() })).optional(),
    options: z.object({ systems: z.array(z.enum(systems)) }),
  }),
  packages: z.array(
    z.object({
      install_id: toolName,
      system: z.enum(systems),
      version: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[a-zA-Z0-9_.+:-]+$/),
      'locked-url': z.string().regex(/^github:NixOS\/nixpkgs\/[0-9a-f]{40}\?narHash=/),
      'locked-flake-attr-path': z.string(),
    }),
  ),
})

// Reject locks that would omit a requested tool on the other architecture.
export function toolInventory(text: string, expected?: string[]): PackageVersion[] {
  const { manifest, packages } = lock.parse(JSON.parse(text))
  const names = Object.keys(manifest.install ?? {}).sort()
  if (
    new Set(manifest.options.systems).size !== systems.length ||
    packages.length !== names.length * systems.length ||
    (expected && JSON.stringify(names) !== JSON.stringify(expected))
  )
    throw new Error('Incomplete Flox lock. Both ARM64 and x86 Linux must resolve all requested tools.')
  return names.map((name) => {
    if (manifest.install?.[name]?.flake !== nixpkgs + name)
      throw new Error('Unexpected source for ' + name + '. Review the Flox manifest before installing.')
    const builds = systems.map((system) =>
      packages.find(
        (p) =>
          p.system === system &&
          p.install_id === name &&
          p['locked-flake-attr-path'] === 'legacyPackages.' + system + '.' + name,
      ),
    )
    const first = builds[0]
    if (!first || builds.some((p) => p?.version !== first.version || p['locked-url'] !== first['locked-url']))
      throw new Error('Flox could not lock the same version of ' + name + ' for ARM64 and x86 Linux.')
    return { name, version: first.version }
  })
}

const digest = (text: string) => createHash('sha256').update(text.trim()).digest('hex')

// The Linux service and its children already search ~/.bin. Stable targets allow
// active agents to pick up new tools without restarting. Preserve personal binaries.
const expose = `set -eu
cd /home/sky
mkdir -p .bin
for binary in /var/lib/sky-flox/current/bin/*; do
  [ -x "$binary" ] && [ -f "$binary" ] || continue
  name=$(basename "$binary")
  case "$name" in sky|sky-service|bun) continue ;; esac
  if [ ! -e ".bin/$name" ] && [ ! -L ".bin/$name" ]; then ln -sT "$binary" ".bin/$name"; fi
done`

async function installer(vm: Machine, kind: string) {
  const script = await readFile(new URL('./flox.sh', import.meta.url), 'utf8')
  return (step: string, ...args: string[]) =>
    vm.command(
      [
        ...exec,
        '--user',
        'sky-flox',
        '--',
        ...clean,
        'HOME=' + home,
        'USER=sky-flox',
        'PATH=/opt/sky-nix/bin:/usr/bin:/bin',
        'NIX_REMOTE=daemon',
        'FLOX_DISABLE_METRICS=true',
        '/bin/bash',
        '-euc',
        script,
        'sky-tools',
        step,
        kind,
        ...args,
      ],
      920_000,
    )
}

async function linkTools(vm: Machine) {
  await vm.command([
    ...exec,
    '--user',
    'sky',
    '--',
    ...clean,
    'HOME=/home/sky',
    'PATH=/usr/bin:/bin',
    '/bin/bash',
    '-ec',
    expose,
  ])
}

export interface LockedTools {
  manifest: string
  lock: string
  digest: string
}

export async function readLockedTools(dir: string, expected: string): Promise<LockedTools> {
  const manifest = await readFile(join(dir, 'manifest.toml'), 'utf8')
  const lock = await readFile(join(dir, 'manifest.lock'), 'utf8')
  if (digest(lock) !== expected || manifest !== manifestFor(toolInventory(lock).map((t) => t.name)))
    throw new Error('The saved Flox manifest or lock changed. Run Check portable tools before beaming.')
  return { manifest, lock, digest: expected }
}

// The source runs only a maintenance command. Do not start the daemon or resolve anything there.
export async function captureTools(vm: Machine, local: string) {
  const run = await installer(vm, 'beam')
  const lock = await run('lock')
  const id = digest(lock)
  const saved = await readLockedTools(join(local, 'software', 'flox', id), id).catch(() => {
    throw new Error('The host has no verified copy of these tools. Run Check portable tools and retry Beam.')
  })
  if (saved.lock !== lock || saved.manifest !== (await run('manifest')))
    throw new Error('The active environment differs from its saved copy. Run Check portable tools and retry Beam.')
  return saved
}

// Restore the reviewed derivations verbatim. A failed replay must never re-resolve the flake.
export async function restoreTools(vm: Machine, dir: string, expected: string) {
  const saved = await readLockedTools(dir, expected)
  await prepareFlox(vm, 'migrate')
  const run = await installer(vm, 'beam')
  await run('inspect')
  await vm.command(['cp', '--mode', '644', join(dir, 'manifest.lock'), vmName + ':/run/sky-beam.lock'], 60_000)
  await run('restore', saved.manifest)
  await run('apply', expected)
  if ((await run('inspect')) !== saved.lock || (await run('manifest')) !== saved.manifest)
    throw new Error('Flox activation changed the locked environment. Beam could not verify the destination.')
  await linkTools(vm)
  return toolInventory(saved.lock)
}

export async function installTools(
  vm: Machine,
  task: Task,
  result: Result,
  progress: (message: string) => Promise<void>,
) {
  const { entry, approved, access, roots } = task
  await progress('Checking the private Nix installation')
  await prepareFlox(vm, 'migrate')
  const run = await installer(vm, entry.kind)
  const current = await run('inspect')
  const installed = current.trim() ? toolInventory(current) : []
  result.tools = installed
  const previous = new Map(installed.map((p) => [p.name, p.version]))
  const names = [...new Set([...previous.keys(), ...entry.packages])].sort()
  await progress('Resolving portable tools for ARM64 and x86 Linux')
  const manifest = manifestFor(names)
  const plan = await run('plan', manifest)
  const tools = toolInventory(plan, names)
  entry.lockDigest = digest(plan)
  entry.changes = tools
    .filter((p) => p.version !== previous.get(p.name))
    .map((p) => ({ ...p, previous: previous.get(p.name) }))
  const reason =
    reviewReason(entry.kind, entry.changes, access) ??
    (entry.kind === 'install' && access === 'ask' && digest(current) !== entry.lockDigest
      ? 'The locked tools changed without a version change. Review before installing.'
      : undefined)
  if (
    approved &&
    (approved.source !== 'flox' ||
      approved.kind !== entry.kind ||
      JSON.stringify(approved.packages) !== JSON.stringify(entry.packages) ||
      approved.lockDigest !== entry.lockDigest ||
      JSON.stringify(approved.changes) !== JSON.stringify(entry.changes))
  ) {
    entry.status = 'review'
    entry.message = 'The Flox plan changed. Review the new lock before installing.'
    return
  }
  if (reason && !approved) {
    entry.status = 'review'
    entry.message = reason
    return
  }
  await progress('Verifying and activating the locked tools')
  await remember(roots, entry)
  await run('apply', entry.lockDigest)
  const published = await run('inspect')
  if (digest(published) !== entry.lockDigest)
    throw new Error('The active Flox environment did not match the reviewed lock.')
  result.tools = tools
  // Keep the exact inputs on the owner side, even if the VM is stopped or unavailable.
  // Each verified lock has its own directory so a partial write cannot mix generations.
  const snapshot = join(roots.DIR_SKY_LOCAL, 'software', 'flox', entry.lockDigest)
  await atomicWrite(join(snapshot, 'manifest.toml'), manifest)
  await atomicWrite(join(snapshot, 'manifest.lock'), published)
  await linkTools(vm)
  if (entry.kind === 'tools') {
    await progress('Reclaiming unused Nix packages')
    await run('clean')
  }
  entry.status = 'complete'
  entry.message = entry.changes.length
    ? 'Verified ' +
      entry.changes.length +
      (entry.changes.length === 1 ? ' portable tool change.' : ' portable tool changes.')
    : 'Flox environment verified.'
}
