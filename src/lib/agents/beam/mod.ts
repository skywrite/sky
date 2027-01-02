import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readJson } from '#lib/jobs/files.ts'
import { browserMode, installFile, taskStatus } from '../background.ts'
import { mediated, startMediated } from '../broker/start.ts'
import { policy } from '../broker/state.ts'
import { createAgentsHost, setupBusy, type HostConfig } from '../host.ts'
import { browserArchive, skyImage } from '../images.ts'
import { releaseNumber } from '../restarts.ts'
import {
  actualResources,
  bootCommand,
  checkMachine,
  createArgs,
  findSmolvm,
  health,
  machine,
  mountPaths,
  stateDir,
  updateArgs,
  vmName,
  type MachineInfo,
} from '../runtime.ts'
import { stopMachine, verifyDisksClosed } from '../shutdown.ts'
import { reconcile, save } from '../software/state.ts'
import { idle } from '../software/worker.ts'
import { flush, restoreGuest, saveGuest } from './guest.ts'
import { repository } from './snapshot.ts'
import { cloneDisk, handoff, type Direction } from './transfer.ts'

const maintenance = ['/bin/sleep', 'infinity']

export function checkBoot(info: MachineInfo, expected = bootCommand) {
  if (info.credentials?.length) throw new Error('Remove direct SmolVM credentials before beaming.')
  if (info.entrypoint?.length || JSON.stringify(info.cmd) !== JSON.stringify(expected))
    throw new Error('The VM has an unexpected boot command. Check the SmolVM installation before continuing.')
}

export async function beam(
  config: HostConfig,
  key: string,
  direction: Direction,
  progress: (message: string) => void = () => {},
) {
  return createAgentsHost(config).withAgent(
    key,
    async (record) => {
      const { registration, port, timezone } = record
      const roots = config.agentRoots(key)
      const local = roots.DIR_SKY_LOCAL
      const state = stateDir(roots)
      const binary = await findSmolvm()
      if (!binary) throw new Error('Install SmolVM on the owner’s Mac and retry.')
      const vm = machine(binary, roots)
      async function inspect() {
        const current = await vm.inspect()
        if (!current) throw new Error('Restore the missing SmolVM machine before beaming.')
        checkMachine(current, port, await mountPaths(roots))
        return current
      }
      const start = async () => {
        await policy(local, registration, true)
        await releaseNumber(roots, await inspect(), vm.command)
        await startMediated(binary, roots, registration)
      }
      async function stop() {
        const current = await vm.inspect()
        if (current) {
          checkMachine(current, port, await mountPaths(roots))
          if (current.state === 'running') await stopMachine(vm)
          else if (!['created', 'stopped'].includes(current.state))
            throw new Error('Wait for SmolVM to stop and retry.')
        }
        await verifyDisksClosed(state)
      }
      async function resume(running: boolean) {
        const current = await inspect()
        checkBoot(current)
        if (current.state !== 'running') {
          await verifyDisksClosed(state)
          if (current.state !== 'stopped') throw new Error('Could not confirm the VM is stopped.')
          if (!running) return
          await start()
        } else if (!running) throw new Error('The VM started unexpectedly. Check SmolVM before recovery.')
        for (let i = 0; i < 120; i++) {
          // A failed scheduled operation can follow the home to both disks. Match the service watchdog.
          const status = await health(port)
          if (status && (await mediated(local, registration))) {
            if (status === 'degraded')
              progress('Sky is responding but reports an issue. Open the agent’s notebook to review it.')
            return
          }
          await delay(500)
        }
        throw new Error('Sky could not confirm the VM service and network controls. Check the guest service log.')
      }
      const move = await handoff(roots, registration, direction)
      if (move.recover) {
        progress('Restoring the original VM')
        const { running } = await move.recover({ stop, resume })
        return { running }
      }
      const software = await reconcile(roots, registration)
      if (software.running || (await setupBusy(roots)) || (await taskStatus(roots, 'portrait')) === 'running')
        throw new Error('Setup or a software change is in progress. Wait for it to finish and retry Beam.')
      if ((await readJson(installFile(roots))) !== 4) throw new Error('Start the agent to finish setup before beaming.')
      await policy(local, registration, true)
      const source = await inspect()
      checkBoot(source)
      const sizing = actualResources(source)
      if (!sizing) throw new Error('SmolVM could not read the machine size. Check the VM before beaming.')
      const running = source.state === 'running'
      if (!running && source.state !== 'stopped') throw new Error('Wait for a running or stopped machine and retry.')
      const browser = await browserMode(roots)
      progress('Checking the local image and encrypted backup repository')
      const snapshot = await repository(roots, move.dir)
      const pack = direction === 'local' ? await skyImage(roots) : undefined
      const archive = pack && (!browser || browser === 'ready') ? await browserArchive(roots) : undefined
      if (running) {
        if (!(await mediated(local, registration)) || !(await idle(port)))
          throw new Error(
            'Sky could not confirm an idle agent with network controls. Wait for activity to finish or stop the agent first.',
          )
        await flush(vm)
      }

      const bootClone = async (disk: string, work: string) => {
        await cloneDisk(disk, work, state)
        const clone = await inspect()
        checkBoot(clone)
        if (clone.state !== 'stopped') throw new Error('The saved VM is not stopped.')
        const resize = updateArgs(clone, sizing)
        if (resize) await vm.command(resize, 120_000)
        await vm.command(['update', '--name', vmName, '--', ...maintenance])
        checkBoot(await inspect(), maintenance)
        await start()
      }

      progress('Parking the original VM')
      const saved = await move.run(running, {
        stop,
        resume,
        async transfer({ original, work, previous }) {
          const payload = join(work, 'payload')
          const restored = join(work, 'restored')
          await mkdir(payload, { mode: 0o700 })
          progress('Reading the home directory and portable tools from a private copy')
          await bootClone(original, work)
          const files = await saveGuest(vm, local, payload, software.state.tools)
          await stop()
          const donor = join(work, 'donor')
          await rename(state, donor)
          await rm(donor, { recursive: true })
          progress('Backing up the notebook, data and guest files and verifying the restore')
          const id = await snapshot(payload, restored)
          if (previous) {
            progress('Preparing the previous local VM')
            await bootClone(previous, work)
          } else {
            if (!pack) throw new Error('The Ubuntu image is missing. Check the image cache and retry.')
            progress('Creating a clean local VM')
            await mkdir(state, { mode: 0o700 })
            await vm.command(createArgs(port, await mountPaths(roots), pack, sizing, maintenance), 120_000)
            checkBoot(await inspect(), maintenance)
            await start()
            await vm.install('service', timezone)
            if (archive) {
              await vm.command(['cp', '--mode', '644', archive, vmName + ':/var/cache/sky-browser.tar'], 180_000)
              await vm.install('browser-local', timezone)
            }
          }
          progress('Restoring the guest home and verifying the locked tools')
          const tools = await restoreGuest(vm, restored, files)
          if (tools.length) progress('Verified ' + tools.map((t) => t.name + ' ' + t.version).join(', '))
          await stop()
          await vm.command(['update', '--name', vmName, '--', ...bootCommand])
          checkBoot(await inspect())
          progress(running ? 'Starting Sky and checking network controls' : 'Checking that the new VM is stopped')
          return { snapshot: id, ...files }
        },
      })
      // Ubuntu inventory and check times describe the old disk. Preserve tools, pending reviews and policy.
      await save(roots, {
        ...software.state,
        inventory: undefined,
        versions: undefined,
        daily: undefined,
        weekly: undefined,
      }).catch(() => progress('The move succeeded. Run Check for updates now to refresh the Ubuntu inventory.'))
      return saved
    },
    direction === 'recover' ? 'recoverBeam' : undefined,
  )
}
