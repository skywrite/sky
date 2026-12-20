import { existsSync } from 'node:fs'
import process from 'node:process'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { DIR_BASE, DIR_SKY_LOCAL, DIR_USER_DATA } from '#config'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { brokerDescription, requestBroker } from '../broker/client.ts'
import { action } from '../broker/protocol.ts'
import { betweenUpdates } from '../software/activity.ts'
import { installDescription, requestPackages } from '../software/client.ts'
import { installRequest } from '../software/policy.ts'
import type { TerminalResult } from './outcome.ts'

// An agent name in a config file alone must never enable shell access on the owner's machine.
export function terminalGuest(): boolean {
  return (
    process.platform === 'linux' &&
    Boolean(process.getuid?.()) &&
    DIR_SKY_LOCAL === '/home/sky/.sky' &&
    DIR_BASE === '/home/sky/Sky' &&
    DIR_USER_DATA === '/home/sky/Sky-Data' &&
    existsSync('/usr/local/bin/sky-boot') &&
    existsSync('/etc/sky-agent.conf') &&
    Boolean(agentIdentity(readSkyConfigFile()?.parsed.agent))
  )
}

export const terminalMission = z.strictObject({
  objective: z
    .string()
    .trim()
    .min(1)
    .max(12000)
    .describe('A self-contained outcome or question for the terminal agent.'),
  context: z.string().trim().max(12000).optional().describe('Relevant facts, input paths and work already done.'),
  constraints: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe('Scope and limits, including any read-only requirement.'),
  expectedOutcome: z.string().trim().max(4000).optional().describe('Deliverable, checks and evidence to return.'),
})

export type TerminalMission = z.infer<typeof terminalMission>
export type TerminalHarness = (
  mission: TerminalMission,
  signal: AbortSignal,
  progress?: (text: string) => void,
) => Promise<TerminalResult>

export const terminalDescription =
  'Delegate an objective to an autonomous agent with a terminal in your own Linux VM. ' +
  'It can investigate problems, process files, compute, operate the system, write programs and run tests. ' +
  'Give it the outcome even when you do not know the steps. It sees only your brief and its environment. ' +
  'Use read-only investigation for questions. Respect the owner’s scope, approvals and privacy. ' +
  'Never bypass a refusal, access the parent notebook or authorize external actions through this tool. ' +
  'Review the returned evidence and outstanding issues before claiming success. Changes in the VM persist.'

export const delegateToTerminalAgent: TerminalHarness = async (mission, signal, progress) => {
  if (!terminalGuest()) throw new Error('Terminal delegation requires a managed Sky agent VM.')
  signal.throwIfAborted()
  const { runPi } = await import('./pi.ts')
  return betweenUpdates(() => runPi(terminalMission.parse(mission), signal, progress))
}

export async function installPackages(input: unknown, signal?: AbortSignal) {
  if (!terminalGuest()) throw new Error('Package installation requires a managed Sky agent VM.')
  return requestPackages(input, signal)
}

export function createTerminalTools(progress?: (text: string) => void): ToolSet {
  if (!terminalGuest()) return {}
  return {
    agent_broker: tool({
      description: brokerDescription,
      inputSchema: z.strictObject({ request: action }),
      execute: ({ request }, options) => requestBroker(request, options.abortSignal),
    }),
    install_packages: tool({
      description: installDescription,
      inputSchema: installRequest,
      execute: (input, options) => installPackages(input, options.abortSignal),
    }),
    delegate_to_terminal_agent: tool({
      description: terminalDescription,
      inputSchema: terminalMission,
      execute: async (mission: TerminalMission, execution?: { abortSignal?: AbortSignal }) => {
        const signal = execution?.abortSignal ?? new AbortController().signal
        try {
          const result = await delegateToTerminalAgent(mission, signal, progress)
          return { success: result.outcome === 'completed', ...result }
        } catch (error) {
          signal.throwIfAborted()
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Terminal delegation failed.',
            recovery: 'Inspect any partial changes in the VM before retrying.',
          }
        }
      },
    }),
  }
}
