import { Button } from '@mantine/core'
import { useState } from 'react'
import type { Activity } from '#lib/workstreams/types.ts'
import { DecisionSources } from './DecisionSources.tsx'
import { workstreamRequest } from './request.ts'
import { useWorkstreamDetail } from './WorkstreamDetailContext.ts'

export function ResumeAction({ activity }: { activity: Activity }) {
  const { item, act, busy } = useWorkstreamDetail()
  const [basis, set] = useState<NonNullable<Activity['decisionBasis']>>({ rationale: '', citations: [] })
  if (
    activity.state !== 'waiting' ||
    activity.kind !== 'action' ||
    activity.agentTask ||
    activity.outboxId ||
    activity.subworkstreamId ||
    activity.actionVerification ||
    item.assignment
  )
    return null
  return (
    <details className="sky-workstream-disclosure">
      <summary>Resume with a document</summary>
      <DecisionSources value={basis} change={set} input />
      <Button
        disabled={busy || !basis.citations.length}
        onClick={() =>
          void act(async () => {
            await workstreamRequest('/' + item.id + '/activities/' + activity.id + '/resume', 'POST', {
              revision: item.revision,
              basis,
            })
          })
        }
      >
        Resume this action
      </Button>
    </details>
  )
}
