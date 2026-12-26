import { mkdir } from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { browserFile, browserMode, copyPortrait, installFile, launch } from './background.ts'
import { startMediated } from './broker/start.ts'
import { skyImage } from './images.ts'
import { rebootRequest, releaseNumber } from './restarts.ts'
import {
  checkFolder,
  createArgs,
  findSmolvm,
  checkMachine,
  health,
  machine,
  mountPaths,
  resizeNeeded,
  stageFile,
  stateDir,
  updateArgs,
  vmName,
  type Operation,
} from './runtime.ts'
import { stopMachine, verifyDisksClosed } from './shutdown.ts'

const defaultRuntime = { findSmolvm, machine, health, skyImage, launch, start: startMediated }
export type ProvisionRuntime = typeof defaultRuntime & {
  onHealthy?: (operation: Operation) => Promise<void> | void
}

export default async function provision(operation: Operation, runtime: ProvisionRuntime = defaultRuntime) {
  const { roots, action, port, timezone, agent, portrait } = operation
  const binary = await runtime.findSmolvm()
  if (!binary) throw new Error('Install SmolVM on the host, then retry.')
  const stage = (message: string) => writeJson(stageFile(roots), message)
  await checkFolder(path.dirname(roots.DIR_SKY_LOCAL))
  await checkFolder(roots.DIR_SKY_LOCAL)
  await mkdir(stateDir(roots), { recursive: true, mode: 0o700 })
  await checkFolder(stateDir(roots))
  const vm = runtime.machine(binary, roots)
  await stage(action === 'stop' ? 'Stopping the virtual machine' : 'Checking the workspace')
  let current = await vm.inspect()
  if (action === 'stop') {
    if (current && current.state !== 'stopped' && current.state !== 'created') await stopMachine(vm)
    await verifyDisksClosed(stateDir(roots))
    return
  }

  // Preserve the existing checkpoints. 1 = Linux tools, 2 = Sky initialized,
  // 3 = Chromium installed by the old installer, 4 = supervised service launched.
  const marker = installFile(roots)
  const installed = (await readJson<number>(marker)) ?? 0
  let browser = await browserMode(roots)
  if (current) checkMachine(current, port, await mountPaths(roots))
  else if (installed)
    throw new Error('The virtual machine is missing. Restore its local runtime to reconnect the notebook.')

  if (action === 'restart') {
    // Check again in the worker. A terminal stop or a disk change can race the owner's confirmation.
    if (!operation.registration || current?.state !== 'running')
      throw new Error('The machine is no longer running. Refresh the agent and choose Start agent if needed.')
    if (current.credentials?.length)
      throw new Error('Remove direct SmolVM credentials before restarting. The machine is still running.')
    if (operation.resources) resizeNeeded(current, operation.resources)
  } else if (operation.recoverBoot) {
    // The owner may have stopped it, new work may have started or the service may have
    // recovered since the host scheduled this job. Check again at the point of disruption.
    if (
      installed < 4 ||
      current?.state !== 'running' ||
      current.credentials?.length ||
      !operation.registration ||
      (await runtime.health(port)) ||
      (await rebootRequest(vm.command)) !== operation.recoverBoot
    )
      return
  }
  if (action === 'restart' || operation.recoverBoot) {
    await stage(
      action === 'restart' ? 'Stopping the virtual machine' : 'Restarting the VM after service recovery failed',
    )
    current = await stopMachine(vm)
    checkMachine(current, port, await mountPaths(roots))
  }

  if (current?.state !== 'running') await verifyDisksClosed(stateDir(roots))
  if (portrait && !installed) await runtime.launch('portrait', operation).catch(() => {})
  if (!current) {
    await stage('Preparing the shared Linux and Sky installation')
    const pack = await runtime.skyImage(roots)
    await stage('Creating the virtual machine')
    browser = 'local'
    await writeJson(browserFile(roots), browser)
    await vm.command(createArgs(port, await mountPaths(roots), pack, operation.resources), 120_000)
  } else if (!browser && installed < 3) {
    browser = 'legacy'
    await writeJson(browserFile(roots), browser)
  }
  if (current?.state !== 'running') {
    await stage('Starting Ubuntu')
    if (!operation.registration) throw new Error('Restart setup from the agent profile to verify this registration.')
    // A SmolVM that keeps its records elsewhere may not need this, so leave the last word to its start.
    if (current) await releaseNumber(roots, current, vm.command).catch(() => {})
    if (current && operation.resources) {
      const update = updateArgs(current, operation.resources)
      if (update) {
        await stage('Applying virtual machine resources')
        await vm.command(update, 120_000)
      }
    }
    await runtime.start(binary, roots, operation.registration)
  }
  if (installed < 2) {
    if (!installed && browser === 'legacy') {
      await stage('Installing Linux tools')
      await vm.install('system', timezone)
      await writeJson(marker, 1)
    }
    await stage('Preparing the private notebook')
    await vm.install(browser === 'local' ? 'workspace' : 'sky', timezone)
    await writeJson(marker, 2)
  }
  await stage('Setting up the agent profile')
  await vm.install('identity', timezone, agent)
  if (installed < 4) {
    await vm.install('service', timezone)
    // Subsequent boots start the supervisor automatically.
    await vm.command([
      'exec',
      '--name',
      vmName,
      '--detach',
      '--',
      '/bin/sh',
      '-c',
      'if ! kill -0 "$(cat /run/sky-agent.pid 2>/dev/null)" 2>/dev/null; then exec /usr/local/bin/sky-boot; fi',
    ])
    await writeJson(marker, 4)
  }
  await stage('Waiting for Sky to answer')
  await copyPortrait(roots, vm.command).catch(() => {})
  for (let i = 0; i < 120; i++) {
    if (await runtime.health(port)) {
      try {
        await runtime.onHealthy?.(operation)
      } catch {
        // Post-health hooks such as proactive inference connection must not fail provisioning.
      }
      if (browser && browser !== 'ready') await runtime.launch('browser', operation).catch(() => {})
      return
    }
    await delay(500)
  }
  throw new Error(
    'The VM started, but Sky did not answer. Stop and start it again, or check /var/log/sky/service.log in the guest.',
  )
}
