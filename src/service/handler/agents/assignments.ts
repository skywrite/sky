import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import type {
  AssignmentCommand,
  ChatHandoff,
  AssignmentDetails,
  AssignmentReport,
  AssignmentSummary,
} from '#lib/agents/assignments.ts'
import { AgentError } from '#lib/agents/host.ts'
import { hash, withLock } from '#lib/outbox/files.ts'
import { cutOff, draftActivity, isAssignment, latestFirst } from '#lib/workstreams/assignment.ts'
import { acceptAssignment, agentProfile } from '#lib/workstreams/handoff.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import type { WorkstreamsRoutesOptions } from '../workstreams/mod.ts'

type Projects = Pick<
  WorkstreamsRoutesOptions,
  'store' | 'run' | 'setup' | 'automation' | 'planDay' | 'identityTime' | 'now' | 'wakeAssignments'
>
const changed = 'The assignment changed. Reload it and review the latest draft before deciding.'

/** Runs only inside the receiving Sky. Personal Sky never reads this notebook or its project records. */
export function guestAssignments(projects: Projects) {
  const { store, now = workstreamNow } = projects
  async function describe(work: WorkstreamRecord, running: boolean): Promise<AssignmentDetails> {
    const task = work.activities.find((a) => a.id === draftActivity)
    if (!isAssignment(work) || !task) throw new AgentError('Assignment unavailable. Check the agent’s Projects page.')
    const draftId = task.artifactIds.at(-1)
    const draft = draftId
      ? await store.readArtifact(work, draftId).then(
          (file) => file.content,
          () => '',
        )
      : ''
    const approved = work.assignment?.approvedDigest
    const revision = hash(JSON.stringify([work.revision, draftId, draft]))
    const runs = running && task.state === 'ready' ? await store.runs(work) : []
    const activeRun = runs.find((run) => run.status === 'running')
    const previous = latestFirst(runs).at(0)
    let status: AssignmentSummary['status']
    let summary = work.sky.lastSummary || 'Waiting to start.'
    if (work.state === 'canceled') {
      status = 'canceled'
      summary = 'Canceled by the owner.'
    } else if (draftId && !draft.trim()) {
      status = 'paused'
      summary = 'The latest draft is missing or unreadable. Restore it in the agent’s project before continuing.'
    } else if (work.state === 'paused' || (await store.getGrant(work.id)).mode === 'off') {
      status = 'paused'
      summary = 'The project or Sky’s responsibility is paused. Review it in the agent’s Projects page.'
    } else if (approved && approved === hash(draft) && work.state === 'completed') {
      status = 'approved'
      summary = 'Approved by the owner. Nothing was published.'
    } else if (approved && draft) {
      status = 'review'
      summary = 'This draft changed after approval. Review the new wording.'
    } else if (task.state === 'waiting') {
      status = task.actionVerification?.outcome === 'accepted' && draft ? 'review' : 'waiting'
      summary = status === 'review' ? task.actionVerification!.rationale : task.waitingFor || summary
    } else if (work.state !== 'active' || task.state !== 'ready' || task.executor !== 'sky') {
      status = 'paused'
      summary = 'Review the assignment and Sky’s responsibility in the agent’s Projects page.'
    } else if (!running) {
      status = 'paused'
      summary = 'Resume the Projects automation in the agent’s notebook to continue.'
    } else if (activeRun) {
      status = 'working'
      summary =
        activeRun.phase === 'terminal' || activeRun.phase === 'terminal_review'
          ? activeRun.summary
          : 'Working on the assignment and checking results against the brief.'
    } else if (previous?.phase === 'awaiting_recovery') {
      status = 'queued'
      summary = previous.summary
    } else if (work.sky.error) {
      status = 'failed'
      summary = work.sky.error.includes('Terminal work stopped')
        ? 'Terminal work stopped. Check the project history and Reasoning model access, then retry to continue where it left off.'
        : work.sky.error.includes('effort limit')
          ? 'The project reached its effort limit. Review its limits in Projects.'
          : /times in a row|No model has answered/.test(work.sky.error)
            ? work.sky.error
            : 'The assignment stopped. Check the agent’s Reasoning model connection and project history, then retry.'
    } else if (cutOff(previous)) {
      status = 'queued'
      summary =
        previous!.summary +
        (previous!.modelAway ? ' Sky continues once it answers again.' : ' Sky continues it at the next project check.')
    } else {
      status = 'queued'
      summary =
        work.assignment?.progress?.summary ??
        (draft ? 'A revision is queued for the next project check.' : 'Queued in the agent’s notebook.')
    }
    return {
      id: work.id,
      title: work.title,
      due: work.due,
      revision,
      status,
      summary: summary.slice(0, 2400),
      brief: work.intent,
      feedback: task.notes,
      draft,
    }
  }

  async function report(agent: string, selectedId?: string, forChat = false): Promise<AssignmentReport> {
    const records = (await store.list()).filter(isAssignment).sort((a, b) => b.created.localeCompare(a.created))
    // A self-started draft has no owner turn to hang from. Surface it directly without inventing
    // a user message or displacing the open assignment the conversation is already about.
    if (forChat && !records.some((work) => work.id === selectedId && work.state === 'active')) {
      selectedId =
        records.find((work) => work.assignment?.initiativeSource && work.state === 'active')?.id ?? selectedId
    }
    const running = records.length > 0 && (await projects.automation())?.status === 'active'
    const items: AssignmentSummary[] = []
    let selected: AssignmentDetails | undefined
    for (const work of records) {
      if (items.length >= 100 && work.id !== selectedId) continue
      const details = await describe(work, running)
      if (work.id === selectedId) selected = details
      const { brief: _brief, feedback: _feedback, draft: _draft, ...summary } = details
      if (items.length < 100) items.push(summary)
    }
    if (selectedId && !selected && !forChat)
      throw new AgentError('This assignment is no longer available. Refresh the list.')
    return { agent, protocol: 1, items, selected }
  }

  async function respond(input: Exclude<AssignmentCommand | ChatHandoff, { action: 'assign' }>, turnId?: string) {
    const work = await store.get(input.id)
    if (!work || !isAssignment(work)) throw new AgentError('This assignment could not be found.')
    if (
      turnId &&
      input.action === 'revise' &&
      work.history.some((entry) => entry.id === turnId && entry.kind === 'revise' && entry.summary === input.feedback)
    )
      return { id: work.id, wake: false }
    const current = await describe(work, (await projects.automation())?.status === 'active')
    if (input.revision !== current.revision || ['approved', 'canceled'].includes(current.status))
      throw new AgentError(changed)
    const task = work.activities.find((a) => a.id === draftActivity)!
    const assignment = work.assignment!
    const at = now()
    let summary: string
    let wake = false
    switch (input.action) {
      case 'approve':
        if (current.status !== 'review' || !current.draft) throw new AgentError(changed)
        assignment.approvedDigest = hash(current.draft)
        task.state = 'done'
        task.waitingFor = ''
        work.state = 'completed'
        summary =
          'Approved draft ' +
          task.artifactIds.at(-1) +
          ' (' +
          assignment.approvedDigest +
          '). No publication authorized.'
        break
      case 'cancel':
        work.state = 'canceled'
        task.state = 'canceled'
        summary = 'Canceled the assignment.'
        break
      case 'retry':
      case 'revise':
        if (input.action === 'retry' ? current.status !== 'failed' : !['review', 'waiting'].includes(current.status))
          throw new AgentError(changed)
        if (input.action === 'revise') {
          if ('document' in input && input.document) assignment.document = input.document
          delete assignment.awaitingGoAhead
          task.notes = [task.notes, input.feedback].filter(Boolean).join('\n\n')
          if (task.notes.length > 24000)
            throw new AgentError('Start a fresh brief. This assignment has reached its feedback limit.')
          summary = input.feedback
        } else {
          assignment.retries++
          summary = 'Requested another attempt.'
        }
        if (assignment.progress) assignment.progress.resumeAt = at
        delete assignment.approvedDigest
        delete task.actionVerification
        delete work.sky.error
        delete work.sky.waitingFor
        task.waitingFor = ''
        task.state = 'ready'
        work.state = 'active'
        wake = true
        break
    }
    work.history.push({
      id: turnId ?? randomUUID(),
      actor: 'human',
      kind: input.action,
      at,
      summary,
      ...(input.action === 'revise' && current.status === 'waiting' && { inReplyTo: current.summary }),
      activityId: draftActivity,
    })
    await store.put({ ...work, updated: at }, work.revision)
    return { id: work.id, wake }
  }

  return {
    profile: () => agentProfile(store),
    report,
    async autonomousWork() {
      const open = (await store.report()).items
        .filter((work) => isAssignment(work) && work.assignment?.initiativeSource && work.state === 'active')
        .slice(0, 5)
      if (!open.length) return
      const running = (await projects.automation())?.status === 'active'
      return Promise.all(
        open.map(async (work) => {
          const { title, status, summary } = await describe(work, running)
          return { title, status, summary }
        }),
      )
    },
    async details(id: string) {
      const item = await store.get(id)
      if (!item || !isAssignment(item)) return undefined
      return describe(item, (await projects.automation())?.status === 'active')
    },
    async submit(agent: string, input: AssignmentCommand | ChatHandoff, turnId?: string) {
      await store.initialize()
      const { id, wake } = await withLock(path.join(store.stateDir, 'assignments.lock'), () =>
        input.action === 'assign' ? acceptAssignment(projects, input) : respond(input, turnId),
      )
      // No request abort signal. The persisted project scan owns recovery after a service restart.
      if (
        (wake || input.action === 'approve' || input.action === 'cancel') &&
        (await projects.automation())?.status === 'active'
      ) {
        const pending = projects.wakeAssignments?.() ?? (wake ? projects.run(id, undefined, 'context') : undefined)
        void pending?.catch(() => {
          // The runner records failures on the project; the scheduled scan can retry.
        })
      }
      return report(agent, id)
    },
  }
}
