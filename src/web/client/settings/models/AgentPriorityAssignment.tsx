import { Select } from '@mantine/core'
import { useState } from 'react'
import { AGENT_PRIORITY as task } from '#universal/ai/tasks.ts'
import type { SettingsData } from '../settings.tsx'
import { refusalOf } from '../settingsBlocks.tsx'
import { ModelIcon } from './ModelIcon.tsx'

export function AgentPriorityAssignment({
  data,
  onSaved,
}: {
  data: SettingsData
  onSaved: (message: string) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const assignment = data.taskAssignments?.[task.id]
  const pin = assignment?.kind === 'preset' ? assignment.value : undefined
  const decisions = data.decisions
  const save = async (value: string | null) => {
    if (!value || busy) return
    setBusy(true)
    setError('')
    try {
      const failure = await refusalOf(
        await fetch('/settings/_api/tasks/' + task.id, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            value === 'role' ? { kind: 'role', value: task.role } : { kind: 'preset', value: value.slice(4) },
          ),
        }).catch(() => null),
      )
      if (failure) setError('Couldn’t save agent priorities. ' + failure)
      else await onSaved('Updated the decision model for agent priorities.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="sky-model-row sky-task-row">
        <span className="sky-model-cell">
          <span className="sky-task-icon">
            <ModelIcon name="assignments" />
          </span>
          <span>
            <strong>{task.label}</strong>
            <small>{task.description}</small>
          </span>
        </span>
        <span className="sky-task-method" data-pinned={Boolean(pin)}>
          <ModelIcon name={pin ? 'pin' : 'assignments'} />
          {pin ? 'Specific preset' : 'Background decisions'}
        </span>
        <div className="sky-task-model">
          <Select
            aria-label="Decision model for agent priorities"
            disabled={busy}
            allowDeselect={false}
            value={pin ? 'pin:' + pin : 'role'}
            data={[
              { value: 'role', label: 'Follow default · ' + decisions?.providerLabel },
              ...(decisions?.choices ?? []).map((c) => ({
                value: 'pin:' + c.profile,
                label: c.providerLabel + ' · ' + c.model,
              })),
            ]}
            onChange={(value) => void save(value)}
          />
        </div>
      </div>
      {error && (
        <p className="sky-set-warn" role="alert">
          {error}
        </p>
      )}
    </>
  )
}
