import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { delegation } from '#lib/coding/harness.ts'
import { brokerDescription, folderDescription, requestBroker } from '../broker/client.ts'
import { brokerOutput } from '../broker/output.ts'
import { action } from '../broker/protocol.ts'
import { managedGuest } from '../managedGuest.ts'
import { betweenUpdates } from '../software/activity.ts'
import { installDescription, requestPackages } from '../software/client.ts'
import { installRequest } from '../software/policy.ts'
import type { TerminalResult } from './outcome.ts'

export function terminalGuest(): boolean {
  return managedGuest()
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
  /** Saves the work under this name until closeJob. Running the same name again continues it. */
  job?: string,
) => Promise<TerminalResult>

export const terminalDescription =
  'Delegate an objective to an autonomous agent with a terminal in your own virtual machine. ' +
  'It can investigate and repair local problems, manage user tools and services, process files, write programs and test local Sky fixes. ' +
  'Give it the outcome even when you do not know the steps. It sees only your brief and its environment. ' +
  'Use read-only investigation for questions. Respect the owner’s scope, approvals and privacy. ' +
  'Never bypass a refusal, access the parent notebook or authorize external actions through this tool. ' +
  'Review the returned evidence and outstanding issues before claiming success. Changes in the VM persist.'

export const delegateToTerminalAgent: TerminalHarness = async (mission, signal, progress, job) => {
  if (!terminalGuest()) throw new Error('Terminal delegation requires a managed Sky agent VM.')
  signal.throwIfAborted()
  const run = delegation('pi')
  if (!run) throw new Error('The configured harness does not support guest assignments.')
  return betweenUpdates(() => run(terminalMission.parse(mission), signal, progress, job))
}

export async function installPackages(input: unknown, signal?: AbortSignal) {
  if (!terminalGuest()) throw new Error('Package installation requires a managed Sky agent VM.')
  return requestPackages(input, signal)
}

export function createTerminalTools(progress?: (text: string) => void): ToolSet {
  if (!terminalGuest()) return {}
  const output = brokerOutput()
  return {
    agent_broker: tool({
      description: folderDescription + ' ' + brokerDescription,
      inputSchema: z.strictObject({ request: action }),
      execute: async ({ request }, options) =>
        output.remember(options.toolCallId, await requestBroker(request, options.abortSignal)),
      toModelOutput: output.toModelOutput,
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
