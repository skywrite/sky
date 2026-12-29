import { Button, Modal, SegmentedControl, Select } from '@mantine/core'
import { useEffect, useState } from 'react'
import { codexPreset } from '#universal/ai/codex.ts'
import {
  assignedPreset,
  assignmentFor,
  taskEffort,
  TASK_ROLES,
  type ModelTask,
  type TaskAssignment,
  type TaskId,
  type TaskRole,
} from '#universal/ai/tasks.ts'
import type { ProfileRow } from '../settings.tsx'
import { refusalOf } from '../settingsBlocks.tsx'
import { promptHref } from '../settingsRoutes.ts'
import { EffectiveModel } from './EffectiveModel.tsx'
import { ModelIcon } from './ModelIcon.tsx'
import { ModelPresetSelect } from './ModelPresetSelect.tsx'
import { presetTitle } from './presets.ts'

// Visiting the linked instructions can take the person out of the picker mid-edit.
const visitingPrompt = new Map<TaskId, TaskAssignment>()

export function TaskAssignmentDialog({
  task,
  current,
  roles,
  profiles,
  navigate,
  onClose,
  onSaved,
}: {
  task: ModelTask
  current: TaskAssignment
  roles: Partial<Record<TaskRole, string>>
  profiles: Map<string, ProfileRow>
  navigate: (to: string) => void
  onClose: () => void
  onSaved: (message: string) => Promise<void>
}) {
  const [choice, setChoice] = useState(() => visitingPrompt.get(task.id) ?? current)
  useEffect(() => {
    visitingPrompt.delete(task.id)
  }, [task.id])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const available =
    task.id === 'agent-codex' ? new Map([...profiles].filter(([, profile]) => codexPreset(profile))) : profiles
  const name = assignedPreset(choice, roles)
  const preset = name ? available.get(name) : undefined
  const effort = taskEffort(task, choice, preset)
  const prompt = 'prompt' in task ? task.prompt : undefined
  const follows = choice.kind === 'role'
  const fallback = assignmentFor(task)
  const canReset = choice.kind !== fallback.kind || choice.value !== fallback.value
  const close = () => {
    if (busy) return
    visitingPrompt.delete(task.id)
    onClose()
  }
  const save = async () => {
    if (busy || !preset) return
    setBusy(true)
    setError('')
    try {
      const failure = await refusalOf(
        await fetch(`/settings/_api/tasks/${task.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(choice),
        }).catch(() => null),
      )
      if (failure) setError(`Couldn’t save the ${task.label.toLowerCase()} assignment. ${failure}`)
      else {
        visitingPrompt.delete(task.id)
        await onSaved(
          `${task.label} ${choice.kind === 'role' ? 'now follows ' + TASK_ROLES[choice.value] : 'now uses ' + presetTitle(preset)}.`,
        )
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      opened
      centered
      title={task.label}
      onClose={close}
      closeOnEscape={!busy}
      closeOnClickOutside={!busy}
      classNames={{ inner: 'sky-sheet-inner', content: 'sky-sheet-content' }}
    >
      <form
        className="sky-model-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <p className="sky-model-intro">{task.instructions}</p>
        <SegmentedControl
          aria-label="Assignment method"
          fullWidth
          disabled={busy}
          value={choice.kind}
          data={[
            { value: 'role', label: 'Follow a role' },
            { value: 'preset', label: 'Specific preset' },
          ]}
          onChange={(kind) =>
            setChoice(kind === 'role' ? { kind: 'role', value: task.role } : { kind: 'preset', value: name ?? '' })
          }
        />
        {follows ? (
          <Select
            label="Model role"
            classNames={{ option: 'sky-sheet-option' }}
            allowDeselect={false}
            disabled={busy}
            value={choice.value}
            data={Object.entries(TASK_ROLES).map(([value, label]) => ({
              value,
              label: fallback.kind === 'role' && value === fallback.value ? `${label} · Sky default` : label,
            }))}
            onChange={(value) => {
              if (value && Object.hasOwn(TASK_ROLES, value)) setChoice({ kind: 'role', value: value as TaskRole })
            }}
          />
        ) : (
          <ModelPresetSelect
            label="Model preset"
            disabled={busy}
            profiles={available}
            value={preset?.name ?? null}
            onChange={(value) => setChoice({ kind: 'preset', value })}
          />
        )}
        <p className="sky-model-caption">
          {effort
            ? 'This task follows the role’s model and uses its own effort setting.'
            : follows
              ? 'This task follows future changes to the role.'
              : 'This task keeps this preset when a role changes.'}
        </p>
        <EffectiveModel
          preset={preset}
          effort={effort}
          unavailable={
            task.id === 'agent-codex'
              ? 'Choose a standard OpenAI preset or a role that uses one.'
              : 'Choose an available role or preset to save.'
          }
        />
        {(prompt || canReset) && (
          <div className="sky-task-links">
            {prompt && (
              <Button
                variant="subtle"
                size="compact-sm"
                disabled={busy}
                onClick={() => {
                  visitingPrompt.set(task.id, choice)
                  navigate(promptHref(prompt))
                }}
              >
                <ModelIcon name="notes" /> Edit instructions
              </Button>
            )}
            {canReset && (
              <Button variant="subtle" size="compact-sm" disabled={busy} onClick={() => setChoice(fallback)}>
                Reset to default
              </Button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="sky-set-warn">
            {error}
          </p>
        )}
        <div className="sky-dialog-actions">
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!preset}>
            Save assignment
          </Button>
        </div>
      </form>
    </Modal>
  )
}
