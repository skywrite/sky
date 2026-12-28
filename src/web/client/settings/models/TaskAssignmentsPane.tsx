import {
  assignedPreset,
  assignmentFor,
  MEETING_CATEGORY,
  taskEffort,
  TASK_GROUPS,
  TASK_ROLES,
  type ModelTask,
} from '#universal/ai/tasks.ts'
import type { ProfileRow, SettingsData } from '../settings.tsx'
import { AgentPriorityAssignment } from './AgentPriorityAssignment.tsx'
import { DecisionAssignment } from './DecisionAssignment.tsx'
import { ModelAssignmentRow } from './ModelAssignmentRow.tsx'
import { ModelIcon } from './ModelIcon.tsx'
import { PhotosSettingsCard } from './PhotosSettingsCard.tsx'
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
  editing?: ModelTask
  navigate: (to: string) => void
  onClose: () => void
  onSaved: (message: string) => Promise<void>
}) {
  const roles = Object.fromEntries(data.models.map((r) => [r.role, r.profile]))
  return (
    <div className="sky-by-task">
      {TASK_GROUPS.map(({ label, tasks }) => (
        <section key={label} className="sky-model-tasks">
          <h2>{label}</h2>
          <div className="sky-model-columns" aria-hidden="true">
            <span>Task</span>
            <span>Assignment</span>
            <span>Model and effort</span>
          </div>
          {tasks.map((task) => {
            const choice = assignmentFor(task, data.taskAssignments)
            const name = assignedPreset(choice, roles)
            const preset = name ? profiles.get(name) : undefined
            return (
              <ModelAssignmentRow
                key={task.id}
                item={task}
                href={taskHref(task.id)}
                icon={taskIcon[task.id]}
                method={choice.kind === 'role' ? `Follows ${TASK_ROLES[choice.value]}` : 'Specific preset'}
                methodIcon={choice.kind === 'role' ? 'assignments' : 'pin'}
                preset={preset}
                effort={taskEffort(task, choice, preset)}
              />
            )
          })}
          {label === 'Agents' && data.decisions && <AgentPriorityAssignment data={data} onSaved={onSaved} />}
          {label === 'Summaries' && data.decisions && (
            <DecisionAssignment task={MEETING_CATEGORY} data={data} onSaved={onSaved} />
          )}
          {label === 'Documents' && <PhotosSettingsCard data={data} onSaved={onSaved} />}
        </section>
      ))}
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
    </div>
  )
}
