import { useCallback, useEffect, useState } from 'react'
import { AgentDetailView } from './AgentDetailView.tsx'
import { moneyRequest } from './request.ts'
import type { MoneyWorkspace } from './types.ts'
import './MoneyMain.css'

/** Embedded Money & purchasing view rendered inside an agent's own Money tab. */
export function EmbeddedAgentMoney({
  agentKey,
  hideAmounts,
  navigate,
}: {
  agentKey: string
  hideAmounts: boolean
  navigate: (to: string) => void
}) {
  const [workspace, setWorkspace] = useState<MoneyWorkspace | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setWorkspace(await moneyRequest<MoneyWorkspace>('/workspace'))
    } catch {
      /* Handled gracefully below. */
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (!workspace) {
    return <p style={{ padding: '18px 0', color: 'var(--sky-dim)' }}>Loading purchasing permissions…</p>
  }

  return (
    <div className="sky-money" style={{ marginTop: 18 }}>
      {notice && (
        <p style={{ marginBottom: 14, color: 'var(--sky-accent)', fontSize: 15 }} role="status">
          {notice}
        </p>
      )}
      <AgentDetailView
        agent={workspace.agents.find((a) => a.key === agentKey)}
        workspace={workspace}
        hideAmounts={hideAmounts}
        navigate={navigate}
        embedded
        onChanged={(msg) => {
          setNotice(msg)
          void load()
        }}
      />
    </div>
  )
}
