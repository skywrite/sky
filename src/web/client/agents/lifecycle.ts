import type { AgentSummary } from '#lib/agents/types.ts'

export const pending = (agent: AgentSummary) =>
  agent.status === 'starting' || agent.status === 'restarting' || agent.status === 'stopping'

export const vmRunning = (agent: AgentSummary) =>
  agent.status === 'running' || agent.status === 'degraded' || !!agent.unresponsive

export function restartBlock(agent: AgentSummary, installingSoftware?: string) {
  if (agent.hasCredentialBindings)
    return 'Review direct SmolVM credentials in All Settings and remove them before restarting.'
  if (agent.browserSetup === 'installing' || installingSoftware)
    return 'Wait for installation to finish before restarting.'
  if (!vmRunning(agent)) return agent.message
}
