import type { AgentSummary } from '#lib/agents/types.ts'
import { EmbeddedAgentMoney } from '../../money/EmbeddedAgentMoney.tsx'
import { useHideAmounts } from '../../money/request.ts'

export function PurchasingSettings({
  agent,
  navigate,
}: {
  agent: AgentSummary
  navigate: (to: string) => void
  onToast: (message: string) => void
}) {
  const [hideAmounts] = useHideAmounts()
  return <EmbeddedAgentMoney agentKey={agent.key} hideAmounts={hideAmounts} navigate={navigate} />
}
