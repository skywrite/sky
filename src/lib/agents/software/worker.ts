import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJson } from '#lib/jobs/files.ts'
import { runExecutable } from '#lib/sys/executable.ts'
import { findSmolvm, runningMachine, vmName } from '../runtime.ts'
import { installTools } from './flox.ts'
import { installRequest, parseInventory, parsePlan, reviewReason, type RuntimeVersions } from './policy.ts'
import { progressFile, remember, type Task, type Result } from './state.ts'

export async function idle(port: number) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/service/status', {
      signal: AbortSignal.timeout(3000),
      redirect: 'error',
    })
    if (!response.ok || !response.body) return false
    // The registered guest controls the response. Never buffer an unlimited status document.
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 65536) return false
      chunks.push(chunk)
    }
    const { data } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      data?: { pending?: unknown; holding?: unknown[] }
    }
    return !data?.pending && Array.isArray(data?.holding) && data.holding.length === 0
  } catch {
    return false
  }
}

// A SmolVM guest boots its bundled kernel. Installing an Ubuntu kernel cannot update it.
async function releases(): Promise<RuntimeVersions> {
  const binary = await findSmolvm()
  const current = binary && (await runExecutable(binary, ['--version'], { timeout: 5000 }))
  const versions: RuntimeVersions = {
    smolvm: current && current.success ? current.stdout.trim().replace(/^smolvm /, '') : 'Unknown',
  }
  const get = async (url: string) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(7000), redirect: 'error' })
    if (!response.ok) throw new Error('Release check failed.')
    return response
  }
  try {
    const repo = 'https://api.github.com/repos/smol-machines/smolvm'
    const { tag_name: tag } = (await (await get(repo + '/releases/latest')).json()) as { tag_name: string }
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error()
    versions.available = tag.slice(1)
    const { sha } = (await (await get(repo + '/contents/libkrunfw?ref=' + tag)).json()) as { sha: string }
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error()
    const make = await (
      await get('https://raw.githubusercontent.com/smol-machines/libkrunfw/' + sha + '/Makefile')
    ).text()
    versions.kernel = /^KERNEL_VERSION\s*[:?]?=\s*linux-([\d.]+)/m.exec(make)?.[1]
    if (!versions.kernel) throw new Error()
  } catch {
    versions.issue = 'Could not verify the latest SmolVM and kernel versions. Retry the update check later.'
  }
  return versions
}

export default async function worker(task: Task): Promise<Result> {
  const { roots, port, entry, approved } = task
  const { kind, packages, id } = entry
  const result: Result = { entry }
  const progress = (message: string) => writeJson(progressFile(roots), { id, message })
  try {
    if (kind === 'install') {
      installRequest.parse({ packages, source: entry.source ?? 'ubuntu' })
      if (task.access === 'off') throw new Error('Package installation is disabled.')
    } else if ((kind !== 'security' && kind !== 'weekly' && kind !== 'tools') || packages.length)
      throw new Error('Invalid update request.')
    if (approved && (approved.source ?? 'ubuntu') !== (entry.source ?? 'ubuntu'))
      throw new Error('The package source changed. Request a new plan.')
    const stat = await lstat(join(roots.DIR_SKY_LOCAL, 'agent.json'))
    if (!stat.isFile() || [stat.ino, stat.birthtimeMs, port].join('-') !== task.registration)
      throw new Error('The registered machine has changed. Refresh the agent profile.')
    const vm = await runningMachine(task)
    if (entry.source === 'flox') {
      if (kind !== 'install' && (kind !== 'tools' || !(await idle(port))))
        throw new Error('Wait for the agent to be idle before updating tools.')
      await installTools(vm, task, result, progress)
      return result
    }
    if (kind === 'tools') throw new Error('Invalid tool update request.')
    const script = await readFile(new URL('./apt.sh', import.meta.url), 'utf8')
    const run = (step: 'inspect' | 'plan' | 'apply', digest = '') =>
      vm.command(
        [
          'exec',
          '--name',
          vmName,
          '--user',
          'root',
          '--workdir',
          '/',
          '--timeout',
          '15m',
          '--',
          '/usr/bin/env',
          '-i',
          'PATH=/usr/sbin:/usr/bin:/sbin:/bin',
          'HOME=/root',
          'LC_ALL=C',
          'DEBIAN_FRONTEND=noninteractive',
          'SKY_PLAN=' + digest,
          '/bin/bash',
          '--noprofile',
          '--norc',
          '-euc',
          script,
          'sky-packages',
          step,
          kind,
          ...packages,
        ],
        920_000,
      )
    await progress('Checking disk space and installed packages')
    result.inventory = parseInventory(await run('inspect'))
    await progress('Refreshing signed Ubuntu indexes and checking dependencies')
    const plan = await run('plan')
    const changes = parsePlan(plan)
    entry.changes = changes
    const reason = reviewReason(kind, changes, task.access)
    if (
      approved &&
      (approved.kind !== kind ||
        JSON.stringify(approved.packages) !== JSON.stringify(packages) ||
        JSON.stringify(approved.changes) !== JSON.stringify(changes))
    ) {
      entry.status = 'review'
      entry.message = 'The plan changed. Review the new versions before installing.'
      return result
    }
    if (reason && !approved) {
      entry.status = 'review'
      entry.message = reason
      return result
    }
    if (kind !== 'install' && !(await idle(port)))
      throw new Error('Maintenance deferred while the agent is busy. Retry when idle.')
    await progress(kind === 'install' ? 'Installing ' + packages.join(', ') : 'Applying Ubuntu updates')
    if (changes.length || kind === 'weekly') {
      // Keep the proposed versions even if the host exits during dpkg.
      await remember(roots, entry)
      try {
        await run('apply', createHash('sha256').update(plan).digest('hex'))
      } finally {
        result.inventory = parseInventory(await run('inspect'))
      }
    }
    const installed = new Map(result.inventory.installed.map((p) => [p.name, p.version]))
    for (const pkg of packages)
      if (!installed.has(pkg))
        throw new Error('Ubuntu did not install ' + pkg + '. Check the exact binary package name.')
    for (const change of changes)
      if (installed.get(change.name) !== change.version)
        throw new Error(
          'Ubuntu did not finish configuring ' + change.name + '. Review the package state before retrying.',
        )
    if (kind === 'weekly') {
      await progress('Checking SmolVM and the bundled Linux kernel')
      result.versions = await releases()
    }
    entry.status = 'complete'
    entry.message = changes.length
      ? 'Verified ' + changes.length + (changes.length === 1 ? ' package change.' : ' package changes.')
      : kind === 'install'
        ? 'Already installed.'
        : 'Ubuntu packages are current.'
  } catch (error) {
    entry.status = 'failed'
    entry.message =
      error instanceof Error
        ? error.message.slice(0, 500)
        : 'Could not verify the installation. Retry when the VM is idle.'
  }
  return result
}
