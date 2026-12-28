import { AGENT_PRIORITY } from '#universal/ai/tasks.ts'
import type { SettingsData } from '../settings.tsx'
import { DecisionAssignment } from './DecisionAssignment.tsx'

export function AgentPriorityAssignment(props: { data: SettingsData; onSaved: (message: string) => Promise<void> }) {
  return <DecisionAssignment task={AGENT_PRIORITY} {...props} />
}
