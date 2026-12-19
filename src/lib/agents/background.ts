import { join } from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { createProcessJob } from '#lib/jobs/mod.ts'
import { browserArchive } from './images.ts'
import { portraitPath, readPortrait } from './portrait.ts'
import { runningMachine, vmName, type Operation, type Roots } from './runtime.ts'

type Task = 'browser' | 'portrait'
type Input = { task: Task; operation: Operation }
export const installFile = (roots: Roots) => join(roots.DIR_SKY_LOCAL, 'install.json')
export const browserFile = (roots: Roots) => join(roots.DIR_SKY_LOCAL, 'browser.json')
export const browserMode = (roots: Roots) => readJson<'local' | 'legacy' | 'ready'>(browserFile(roots))

function job(roots: Roots, task: Task) {
  return createProcessJob<Input, void>({ dir: join(roots.DIR_SKY_LOCAL, task), module: import.meta.url })
}

export const taskStatus = async (roots: Roots, task: Task) => (await job(roots, task).status())?.status

export async function launch(task: Task, operation: Operation) {
  const worker = job(operation.roots, task)
  // A retry must never pay for a second render, even if the first worker failed.
  if (task === 'portrait' && (await worker.status())) return
  await worker.start({ task, operation })
}

export async function copyPortrait(roots: Roots, command: (args: string[]) => Promise<string>) {
  if (await readPortrait(roots.DIR_SKY_LOCAL))
    await command(['cp', '--mode', '644', portraitPath(roots.DIR_SKY_LOCAL), vmName + ':/home/sky/.sky/portrait.png'])
}

export default async function background({ task, operation }: Input) {
  const { roots, timezone, agent } = operation
  if (task === 'portrait') {
    const { generatePortrait } = await import('./generatePortrait.ts')
    await generatePortrait(roots.DIR_SKY_LOCAL, agent)
    // The first boot copies images finished before the service launch. A later
    // image also reaches the running guest, or the next start if it was stopped.
    if ((await readJson(installFile(roots))) === 4) await copyPortrait(roots, (await runningMachine(operation)).command)
    return
  }
  const mode = await browserMode(roots)
  if (!mode || mode === 'ready') return
  const archive = mode === 'local' ? await browserArchive(roots) : undefined
  // Downloading can outlive the VM. Recheck the machine before writing anything to it.
  const vm = await runningMachine(operation)
  if (archive) {
    await vm.command(['cp', '--mode', '644', archive, vmName + ':/var/cache/sky-browser.tar'], 180_000)
    await vm.install('browser-local', timezone)
  } else {
    await vm.install('browser', timezone)
  }
  await writeJson(browserFile(roots), 'ready')
}
