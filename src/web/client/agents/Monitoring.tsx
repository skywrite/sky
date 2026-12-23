import type { Coverage } from '#lib/agents/broker/protocol.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'

export function Monitoring({ agent, report }: { agent: AgentSummary; report: Coverage }) {
  const recent = report.heartbeat && epochMillisecondsNow() - report.heartbeat < 30000
  return (
    <p>
      {report.network
        ? 'This Mac monitors new TCP connections.'
        : agent.hasCredentialBindings
          ? 'Network controls are off. SmolVM cannot start with both direct credentials and network controls. Review shared model access and remove the direct binding in SmolVM before restarting.'
          : 'Network controls are off. Start or restart the agent to apply them.'}{' '}
      {!report.settings.monitor
        ? 'Linux process sampling is off.'
        : recent
          ? 'Linux process samples are arriving.'
          : agent.status === 'stopped'
            ? 'Linux process sampling resumes when the agent starts.'
            : 'Waiting for Linux process samples.'}
    </p>
  )
}
