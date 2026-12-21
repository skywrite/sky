import { Button, Checkbox, Textarea, TextInput } from '@mantine/core'
import type { Workstream } from '#lib/workstreams/types.ts'

type Goals = NonNullable<Workstream['goals']>

export function ProjectGoals({
  goals,
  change,
  disabled,
  creating,
}: {
  goals: Goals
  change: (next: Goals) => void
  disabled: boolean
  creating?: boolean
}) {
  const update = (id: string, changes: Partial<Goals[number]>) =>
    change(goals.map((g) => (g.id === id ? { ...g, ...changes } : g)))
  return (
    <div className="sky-project-goals">
      {goals.map((goal, i) => (
        <div className="sky-project-goal" key={goal.id}>
          <div className="sky-workstream-row">
            <TextInput
              label={'Goal ' + (i + 1)}
              placeholder="What needs to be true?"
              value={goal.title}
              disabled={disabled}
              maxLength={500}
              onChange={(e) => update(goal.id, { title: e.target.value })}
            />
            <Button size="xs" disabled={disabled} onClick={() => change(goals.filter((g) => g !== goal))}>
              Remove
            </Button>
          </div>
          {!creating && (
            <>
              <Checkbox
                label="Achieved"
                checked={goal.done}
                disabled={disabled}
                onChange={(e) => update(goal.id, { done: e.target.checked })}
              />
              <Textarea
                label="Evidence or progress"
                autosize
                value={goal.evidence}
                maxLength={2400}
                disabled={disabled}
                onChange={(e) => update(goal.id, { evidence: e.target.value })}
              />
            </>
          )}
        </div>
      ))}
      <Button
        size="sm"
        disabled={disabled || goals.length >= 100}
        onClick={() => change([...goals, { id: crypto.randomUUID(), title: '', done: false, evidence: '' }])}
      >
        ＋ Add goal
      </Button>
    </div>
  )
}
