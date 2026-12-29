import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { z } from 'zod'
import { DIR_SKY_LOCAL } from '#config'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { proposalInput, proposeSky } from '../maintenance/localSky.ts'
import { installDescription } from '../software/client.ts'
import { installRequest } from '../software/policy.ts'
import { installPackages } from './mod.ts'

/** These tools depend on the guest, never on Pi's extension context. */
export type GuestTool = Omit<ToolDefinition, 'execute'> & {
  execute(
    id: string,
    input: unknown,
    canceled?: AbortSignal,
    update?: unknown,
    context?: unknown,
  ): ReturnType<ToolDefinition['execute']>
}

export async function guestTools(signal: AbortSignal) {
  const install: GuestTool = {
    name: 'install_packages',
    label: 'Install Ubuntu packages',
    description: installDescription,
    parameters: z.toJSONSchema(installRequest, { target: 'draft-7' }) as ToolDefinition['parameters'],
    executionMode: 'sequential',
    async execute(_id, input) {
      const result = await installPackages(input, signal)
      if (!result.success) throw new Error(JSON.stringify({ diagnostic: result.diagnostic, message: result.message }))
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result }
    },
  }
  const propose: GuestTool = {
    name: 'propose_sky_improvement',
    label: 'Propose a Sky improvement',
    description:
      'Queue a tested, reusable local Sky change for the owner. List individual paths relative to the prepared worktree, diagnosis, verification and limitations. This never publishes or installs code.',
    parameters: z.toJSONSchema(proposalInput, { target: 'draft-7' }) as ToolDefinition['parameters'],
    executionMode: 'sequential',
    async execute(_id, input) {
      signal.throwIfAborted()
      const entry = await proposeSky(currentInstallation(), DIR_SKY_LOCAL, input)
      return { content: [{ type: 'text', text: JSON.stringify(entry) }], details: {} }
    },
  }
  return [install, propose, (await import('./publicPage.ts')).publicPageTool(signal)]
}
