import { prettyModel } from '#universal/ai/modelName.ts'
import { assignedPreset, assignmentFor, SUMMARY_TASKS, TASK_ROLES, type SummaryTask } from '#universal/ai/tasks.ts'
import type { ProfileRow, SettingsData } from '../settings.tsx'
import { EffortSummary } from './EffortSummary.tsx'
import { ModelIcon } from './ModelIcon.tsx'
import { taskIcon } from './presets.ts'
import { taskHref } from './routes.ts'
import { TaskAssignmentDialog } from './TaskAssignmentDialog.tsx'

export function TaskAssignmentsPane({
  data,
  profiles,
  editing,
  navigate,
  onClose,
  onSaved,
}: {
  data: SettingsData
  profiles: Map<string, ProfileRow>
  editing?: SummaryTask
  navigate: (to: string) => void
  onClose: () => void
  onSaved: (message: string) => Promise<void>
}) {
  const roles = Object.fromEntries(data.models.map((r) => [r.role, r.profile]))
  return (
    <section className="sky-model-tasks sky-by-task">
      <h2>Summaries</h2>
      <div className="sky-model-columns" aria-hidden="true">
        <span>Task</span>
        <span>Assignment</span>
        <span>Model and effort</span>
      </div>
      {SUMMARY_TASKS.map((task) => {
        const choice = assignmentFor(task, data.taskAssignments)
        const name = assignedPreset(choice, roles)
        const preset = name && profiles.get(name)
        return (
          <a
            className="sky-model-row sky-task-row"
            key={task.id}
            href={taskHref(task.id)}
            aria-label={`Change model for ${task.label}`}
            aria-describedby={`${task.id}-method ${task.id}-model`}
          >
            <span className="sky-model-cell">
              <span className="sky-task-icon" data-task={task.id}>
                <ModelIcon name={taskIcon[task.id]} />
              </span>
              <span>
                <strong>{task.label}</strong>
                <small>{task.description}</small>
              </span>
            </span>
            <span className="sky-task-method" id={`${task.id}-method`} data-pinned={choice.kind === 'preset'}>
              <ModelIcon name={choice.kind === 'role' ? 'assignments' : 'pin'} />
              {choice.kind === 'role' ? `Follows ${TASK_ROLES[choice.value]}` : 'Specific preset'}
            </span>
            <span className="sky-task-model" id={`${task.id}-model`}>
              {preset ? (
                <>
                  {prettyModel(preset.model)}
                  <EffortSummary profile={preset} full />
                </>
              ) : (
                'Preset unavailable'
              )}
            </span>
            <ModelIcon name="right" />
          </a>
        )
      })}
      <p className="sky-model-footnote">
        <ModelIcon name="info" />
        Tasks that follow a role pick up changes you make in Assignments.
      </p>
      {editing && (
        <TaskAssignmentDialog
          key={editing.id}
          task={editing}
          current={assignmentFor(editing, data.taskAssignments)}
          roles={roles}
          profiles={profiles}
          navigate={navigate}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </section>
  )
}
