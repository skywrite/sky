import { z } from 'zod'
import { runExecutable } from '#lib/sys/executable.ts'
import { PROFILES } from '#shared/ai/defaultProfiles.ts'
import { codexPreset } from '#universal/ai/codex.ts'
import { EFFORTS, effortLabel } from '#universal/ai/effort.ts'
import { prettyModel } from '#universal/ai/modelName.ts'
import { stateDir, vmName, type Roots } from '../runtime.ts'

export type CodexSetup =
  | { state: 'preparing' | 'update' | 'install' | 'model' | 'relay' | 'sign-in' }
  | { state: 'ready'; label: string }

// Run outside the registration lock, as the guest user. The relay remains independent of the
// installed guest checkout. Keep the guest import compatible with the first Codex adapter,
// which exports the executable runner as runCommand.
const check = `
import { readSkyConfigFile } from '/home/sky/sky-app/src/_shared-ts/config/loader.ts'
import { sharedFetch } from '/home/sky/sky-app/src/_shared-ts/ai/sharedInference.ts'
import { runCommand as runExecutable } from '/home/sky/sky-app/src/lib/sys/command.ts'
import { managedGuest } from '/home/sky/sky-app/src/lib/agents/managedGuest.ts'
import { codexModel } from '/home/sky/sky-app/src/lib/agents/terminal/codex.ts'
import { codexBinary } from '/home/sky/sky-app/src/lib/agents/terminal/codexInstall.ts'
async function verify() {
  if (!managedGuest() || readSkyConfigFile()?.parsed.agent?.harness !== 'codex') return 'update'
  let step = 'model'
  try {
    const preset = codexModel()
    step = 'install'
    const binary = await codexBinary(AbortSignal.timeout(310000))
    if (!(await runExecutable(binary, ['--version'], {timeout: 10000})).success) return step
    step = 'relay'
    const reply = await sharedFetch('/home/sky/.sky/codex.sock')('sky:check-codex', {
      method: 'POST', signal: AbortSignal.timeout(10000)
    })
    if (reply.ok && (await reply.json()).ready === true) return preset
  } catch {}
  return step
}
console.log(JSON.stringify(await verify()))
`

const result = z.union([
  z.enum(['update', 'model', 'install', 'relay']),
  z.strictObject({ model: z.string().max(100), effort: z.enum(EFFORTS).nullable() }),
])

/** Only accept a recognized model or a fixed diagnostic. Never display text supplied by the VM. */
export async function prepareGuestCodex(
  binary: string,
  roots: Roots,
  signal: AbortSignal,
  run = runExecutable,
): Promise<CodexSetup> {
  const reply = await run(
    binary,
    [
      '--state-dir',
      stateDir(roots),
      'machine',
      'exec',
      '--name',
      vmName,
      '--timeout',
      '6m',
      '--user',
      'sky',
      '--env',
      'HOME=/home/sky',
      '--',
      '/home/sky/.bun/bin/bun',
      '--no-env-file',
      '-e',
      check,
    ],
    { signal, timeout: 365_000, maxBuffer: 16384 },
  )
  signal.throwIfAborted()
  if (!reply.success) return { state: 'update' }
  const value = result.parse(JSON.parse(reply.stdout))
  if (typeof value === 'string') return { state: value }
  if (!Object.values(PROFILES).some((p) => codexPreset(p) && p.model === value.model)) return { state: 'model' }
  return { state: 'ready', label: prettyModel(value.model) + ' · ' + effortLabel(value.effort) }
}
