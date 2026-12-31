import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { agentAppIndex, appLocal } from '#lib/agents/appRegistry.ts'
import type {
  AssignmentCommand,
  ChatHandoff,
  AssignmentDetails,
  AssignmentReport,
  AssignmentSummary,
  RequestRecord,
} from '#lib/agents/assignments.ts'
import { interpretOwnerFeedback } from '#lib/agents/feedback.ts'
import { AgentError } from '#lib/agents/host.ts'
import { describeFailure } from '#lib/agents/inference/rejection.ts'
import { addAgentLesson } from '#lib/agents/lessons.ts'
import { workPolicy } from '#lib/agents/managedGuest.ts'
import {
  answersRequest,
  canCommissionMission,
  assignmentBudget,
  cutOff,
  feedbackPickup,
  ownerFeedback,
  dailyEffortLimit,
  totalEffortLimit,
  draftActivity,
  isAssignment,
  isHealthInvestigation,
  lastOwnerAction,
  openPreviews,
  workRequest,
  latestFirst,
} from '#lib/agents/work/assignment.ts'
import { plannedTodos, readyTodos, resumeHold } from '#lib/agents/work/assignmentProgress.ts'
import { acceptAssignment, type AssignmentHost, agentProfile, proposedApproach } from '#lib/agents/work/handoff.ts'
import { hash, withLock } from '#lib/jobs/files.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { WorkstreamError, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

const changed = 'The assignment changed. Reload it and review the latest draft before deciding.'
const maxDraftChars = 24000
const truncationNotice = '\n\n… (Truncated at 24,000 characters. Open the full file in the agent’s notebook.)'

function clampDraft(text: string): string {
  if (text.length <= maxDraftChars) return text
  let cut = maxDraftChars - truncationNotice.length
  const code = text.charCodeAt(cut - 1)
  if (code >= 0xd800 && code <= 0xdbff) cut--
  return text.slice(0, cut) + truncationNotice
}

/** Only completed requests leave a receipt. A classification or one choice in an open batch does not. */
export function assignmentHistory(work: Pick<WorkstreamRecord, 'id' | 'title' | 'history'>): RequestRecord[] {
  const records: RequestRecord[] = []
  for (const entry of work.history) {
    const change = entry.requestChange
    let outcome: RequestRecord['outcome'] = 'resolved'
    let reason: string
    let title = entry.requestTitle || work.title
    if (change) {
      if (change.action === 'classify') continue
      if (change.action === 'withdraw') outcome = 'withdrawn'
      if (change.action === 'revise') outcome = 'revised'
      if (change.action === 'consolidate') outcome = 'consolidated'
      title = entry.inReplyTo || title
      reason = entry.summary
    } else {
      if (entry.actor !== 'human' || !answersRequest(entry)) continue
      switch (entry.kind) {
        case 'approve':
          reason = 'You approved the draft.'
          break
        case 'approveApproach':
          reason = 'You approved the approach.'
          break
        case 'dismiss':
          if (!entry.invitation) continue
          reason = 'You dismissed the request for feedback.'
          break
        case 'choose':
          if (!entry.resolved || !entry.invitation) continue
          reason = 'You reviewed every item in this batch.'
          break
        case 'steer':
          if (!entry.invitation) continue
          reason = 'You gave feedback on the update.'
          break
        case 'revise':
          if (entry.proposalOnly || (!entry.inReplyTo && !entry.requestTitle)) continue
          title = entry.inReplyTo || title
          reason = entry.inReplyTo ? 'You answered this question.' : 'You requested changes.'
          break
        case 'retry':
          reason = 'You requested another attempt.'
          break
        case 'cancel':
          if (!entry.requestTitle) continue
          outcome = 'withdrawn'
          reason = 'You canceled the assignment.'
          break
        default:
          continue
      }
    }
    try {
      const at = new ZonedDateTime(entry.at, 'UTC').epochMilliseconds
      records.push({ work: work.id, at, title: title.slice(0, 240), reason: reason.slice(0, 400), outcome })
    } catch {
      // An unreadable timestamp cannot date a decision. Keep the rest of the history.
    }
  }
  return records.reverse()
}

/** Runs only inside the receiving Sky. Personal Sky never reads this notebook or its assignment records. */
export function guestAssignments(host: AssignmentHost) {
  const { store, now = workstreamNow, assignmentsActive = async () => true } = host
  async function describe(
    work: WorkstreamRecord,
    running: boolean,
    sample?: string,
    detailed = true,
  ): Promise<AssignmentDetails> {
    const task = work.activities.find((a) => a.id === draftActivity)
    if (!isAssignment(work) || !task) throw new AgentError('Assignment unavailable. Check Work for this agent.')
    const draftId = task.artifactIds.at(-1)
    const rawDraft = draftId
      ? await store.readArtifact(work, draftId).then(
          (file) => file.content,
          () => '',
        )
      : ''
    const draft = clampDraft(rawDraft)
    const approved = work.assignment?.approvedDigest
    const completed = work.assignment?.completedDigest
    const view = work.assignment?.view
    const revision = hash(
      JSON.stringify(view ? [work.revision, draftId, rawDraft, view] : [work.revision, draftId, rawDraft]),
    )
    const grant = await store.getGrant(work.id)
    const owner = ownerFeedback(work)
    const request = workRequest(work)
    const needsRuns =
      detailed ||
      !!owner ||
      (!!request?.withdrawal && !isHealthInvestigation(work)) ||
      (running && task.state === 'ready') ||
      (work.state === 'completed' && Boolean(completed) && !approved)
    const runs = needsRuns ? await store.runs(work) : []
    const pickup = owner && feedbackPickup(work, runs, owner)
    // A direct update supersedes old execution messages. It never settles an approval or a question.
    const update = work.history.findLast((h) => h.actor === 'sky' && h.kind === 'progress' && !h.operationId)
    const received = update && owner && work.history.indexOf(update) > work.history.indexOf(owner)
    const budget = assignmentBudget(grant, runs, store.today(), store)
    const activeRun = runs.find((run) => run.status === 'running')
    const previous = latestFirst(runs).at(0)
    const progress = work.assignment?.progress
    let scheduleNote: string | undefined
    let status: AssignmentSummary['status']
    let summary = work.sky.lastSummary || 'Waiting to start.'
    if (work.state === 'canceled') {
      status = 'canceled'
      summary = 'Canceled by the owner.'
    } else if (draftId && !rawDraft.trim()) {
      status = 'paused'
      summary = 'The latest draft is missing or unreadable. Restore it in the agent’s Work before continuing.'
    } else if (work.state === 'paused' || grant.mode === 'off') {
      status = 'paused'
      summary = 'The assignment is paused. Review the assignment in Work.'
    } else if (approved && approved === hash(rawDraft) && work.state === 'completed') {
      status = 'approved'
      summary = 'Approved by the owner. Nothing was published.'
    } else if (completed && completed === hash(rawDraft) && work.state === 'completed') {
      status = 'completed'
    } else if (completed && rawDraft) {
      status = 'review'
      summary = 'This result changed after verification. Review the new wording.'
    } else if (approved && rawDraft) {
      status = 'review'
      summary = 'This draft changed after approval. Review the new wording.'
    } else if (task.state === 'waiting') {
      if (request?.withdrawal) {
        status = 'withdrawn'
        summary = request.withdrawal.summary
      } else {
        status = task.actionVerification?.outcome === 'accepted' && draft ? 'review' : 'waiting'
        summary = status === 'review' ? task.actionVerification!.rationale : task.waitingFor || summary
      }
    } else if (work.state !== 'active' || task.state !== 'ready' || task.executor !== 'sky') {
      status = 'paused'
      summary = 'Review this assignment in Work.'
    } else if (!running) {
      status = 'paused'
      summary = 'Resume Heartbeat to continue this assignment.'
    } else if (update) {
      status = 'queued'
      summary = update.summary
    } else if (activeRun) {
      status = 'working'
      summary =
        activeRun.phase === 'terminal' || activeRun.phase === 'terminal_review'
          ? activeRun.summary
          : (progress?.summary ?? 'Working on the assignment and checking results against the brief.')
    } else if (previous?.phase === 'awaiting_recovery' || previous?.phase === 'checking_repair') {
      status = 'queued'
      summary = previous.summary
    } else if (work.sky.error && work.sky.error !== dailyEffortLimit) {
      status = 'failed'
      summary =
        previous?.modelFailure && previous.summary === work.sky.error
          ? describeFailure(previous.modelFailure)
          : work.sky.error.includes('Terminal work stopped')
            ? 'Terminal work stopped. Check the assignment history and Reasoning model access, then retry to continue where it left off.'
            : work.sky.error === totalEffortLimit || work.sky.error.includes('lifetime effort limit')
              ? totalEffortLimit
              : /times in a row|No model has answered/.test(work.sky.error)
                ? work.sky.error
                : 'The assignment stopped. Check the agent’s Reasoning model connection and assignment history, then retry.'
    } else if (cutOff(previous)) {
      status = 'queued'
      summary =
        previous!.summary +
        (previous!.modelAway ? ' Sky continues once it answers again.' : ' Sky continues it at the next Heartbeat.')
    } else {
      status = 'queued'
      const last = work.history.at(-1)
      summary =
        last?.kind === 'recheck'
          ? last.summary
          : (progress?.summary ??
            (draft ? 'A revision is queued for the next Heartbeat.' : 'Queued in the agent’s notebook.'))
    }
    const active = (status === 'queued' || status === 'working') && !isHealthInvestigation(work)
    const openInvitations =
      !isHealthInvestigation(work) &&
      !work.assignment?.awaitingGoAhead &&
      ['working', 'queued', 'waiting', 'review', 'withdrawn', 'completed', 'failed'].includes(status)
        ? openPreviews(work, runs).filter(({ preview }) => preview.question || preview.report || preview.view)
        : []
    const invitations = detailed ? openInvitations : []
    const question = openInvitations.find(({ preview }) => !!preview.question?.trim())
    const waitingForAction =
      status === 'queued' &&
      !!progress?.waitForAction &&
      (!work.sky.error || work.sky.error === dailyEffortLimit) &&
      !readyTodos(work, undefined, () => true).length
    let dailyLimit: AssignmentSummary['dailyLimit']
    if (
      active &&
      status === 'queued' &&
      !work.assignment?.awaitingGoAhead &&
      !waitingForAction &&
      previous?.phase !== 'awaiting_recovery' &&
      previous?.phase !== 'checking_repair' &&
      (grant.maxRunsTotal === undefined || budget.total < grant.maxRunsTotal) &&
      budget.limit !== undefined &&
      budget.used >= budget.limit
    ) {
      const { used, limit, day } = budget
      dailyLimit = {
        source: limit === grant.maxRunsPerDay ? 'assignment' : 'agent',
        used,
        limit,
        resetOn: new PlainDate(day).addDays(1).ymd,
        revision: hash(JSON.stringify([work.id, grant.revision, day, used, limit])),
      }
      scheduleNote = dailyEffortLimit
    }
    const invitation =
      sample === 'final'
        ? undefined
        : (invitations.find((i) => i.revision === sample) ?? (detailed ? question : undefined) ?? invitations[0])
    const preview =
      invitation?.preview ?? (active && !invitations.length ? openPreviews(work, runs)[0]?.preview : undefined)
    const policy = detailed && !isHealthInvestigation(work) ? workPolicy(store.agentConfigFile) : undefined
    // A progress checkpoint can land while an owner types. Bind steering to the same assignment and
    // owner input across checkpoints, never to a waiting question, approval or another assignment.
    const steeringRevision =
      invitation?.revision ??
      (active
        ? hash(
            JSON.stringify([
              'steer',
              work.id,
              work.assignment?.requestHash,
              work.intent,
              task.notes,
              lastOwnerAction(work),
              preview?.question || preview?.report ? preview : undefined,
            ]),
          )
        : undefined)
    if (
      active &&
      !scheduleNote &&
      !update &&
      preview &&
      (activeRun ? activeRun.preview : !progress && work.history.at(-1)?.kind !== 'recheck')
    )
      summary = preview.summary
    const todos = detailed || active ? plannedTodos(work).slice(0, 32) : []
    const continuingActions =
      active && todos.some((todo) => !todo.done && !todo.blockedBy)
        ? todos.flatMap(({ done, blockedBy }) => (!done && blockedBy && blockedBy !== 'owner' ? [blockedBy] : []))
        : []
    const todoList = detailed
      ? todos.map(({ title, done, blockedBy }) => ({
          title: title.slice(0, 240),
          done,
          ...(blockedBy && { blockedBy: blockedBy.slice(0, 160) }),
        }))
      : []
    // A migration, a classification or unrelated progress can change work.updated while the same ask stays open.
    const requestAtUTC =
      status === 'waiting' || status === 'review'
        ? (request?.at ??
          work.history.findLast((entry) => entry.operationId || entry.requestChange?.action === 'revise')?.at ??
          work.sky.lastReviewedAt ??
          work.created)
        : (question?.at ??
          (status === 'failed' || dailyLimit
            ? (previous?.finished ?? work.sky.lastReviewedAt ?? work.updated)
            : undefined))
    const attemptedCount = detailed ? runs.filter((run) => run.status !== 'nothing').length : 0
    const verificationReasons =
      detailed && task.actionVerification?.reasons.length
        ? task.actionVerification.reasons.slice(0, 20).map((reason) => reason.slice(0, 1000))
        : undefined
    return {
      id: work.id,
      title: work.title,
      due: work.due,
      revision,
      status,
      summary: summary.slice(0, 2400),
      requestAtUTC,
      scheduleNote,
      dailyLimit,
      canResume: work.state === 'paused' && grant.mode !== 'off' ? true : undefined,
      feedbackStatus:
        owner && !['approved', 'canceled'].includes(status)
          ? {
              status: received ? 'received' : !pickup ? 'saved' : pickup.status === 'running' ? 'working' : 'received',
              direction: owner.feedback,
            }
          : undefined,
      acceptsViewAnswer: true,
      brief: work.intent,
      feedback: task.notes,
      draft,
      steeringRevision,
      preview,
      view: detailed && status !== 'withdrawn' ? view : undefined,
      policy,
      awaitingGoAhead: work.assignment?.awaitingGoAhead ? true : undefined,
      // Reports stay in Work. Only an unanswered question belongs in Needs You.
      hasOpenInvitation: question ? true : undefined,
      invitationRevision: question?.revision,
      investigation: isHealthInvestigation(work) || undefined,
      requestApp: status === 'waiting' ? work.assignment?.requestApp : question?.preview.app,
      hasView: (status === 'waiting' || status === 'review' ? view : question?.preview.view) ? true : undefined,
      requestCategory:
        status === 'failed' || (isHealthInvestigation(work) && (status === 'review' || status === 'waiting'))
          ? 'problem'
          : status === 'review' || work.assignment?.awaitingGoAhead
            ? 'approval'
            : status === 'waiting'
              ? work.assignment?.resourceWait
                ? 'problem'
                : (work.assignment?.requestCategory ?? 'question')
              : question
                ? (question.preview.category ?? (question.products?.length ? 'decision' : 'question'))
                : undefined,
      openQuestion: status === 'waiting' ? undefined : question?.preview.question?.trim().slice(0, 1000),
      waitingForAction: waitingForAction || undefined,
      continuingActions: continuingActions.length ? continuingActions : undefined,
      invitations: invitations.length
        ? invitations.map((i) => ({ revision: i.revision, summary: i.preview.summary.slice(0, 160) }))
        : undefined,
      products: invitation?.products,
      choices: invitation
        ? work.history.flatMap((h) => (h.invitation === invitation.revision && h.selection ? [h.selection] : []))
        : undefined,
      resumeAt:
        status === 'queued' && !dailyLimit && !waitingForAction && progress && resumeHold(work, now())
          ? progress.resumeAt
          : undefined,
      todos: todoList.length ? todoList : undefined,
      attemptCount: attemptedCount > 0 ? attemptedCount : undefined,
      runStartedAt: detailed && activeRun ? activeRun.started.slice(0, 40) : undefined,
      verificationReasons,
    }
  }

  async function report(
    agent: string,
    selectedId?: string,
    forChat = false,
    sample?: string,
  ): Promise<AssignmentReport> {
    const records = (await store.list()).filter(isAssignment).sort((a, b) => b.created.localeCompare(a.created))
    // Chat follows the work attached to its own turns. Independent requests belong in Needs You.
    const running = records.length > 0 && (await assignmentsActive())
    const items: AssignmentSummary[] = []
    const publications = records.length
      ? await agentAppIndex(createAppsStore(path.join(store.stateDir, 'apps')), agent, appLocal(store)).servers()
      : []
    let selected: AssignmentDetails | undefined
    for (const work of records) {
      if (items.length >= 100 && work.id !== selectedId) continue
      const details = await describe(work, running, sample, work.id === selectedId)
      const apps = publications
        .filter((app) => app.workId === work.id)
        .slice(0, 60)
        .map(({ slug, title, revision, updatedAt }) => ({ slug, title, revision, updatedAt }))
      if (apps.length) details.apps = apps
      if (
        !publications.some((app) => app.slug === details.requestApp?.slug && (!app.workId || app.workId === work.id)) ||
        details.awaitingGoAhead ||
        !['decision', 'question'].includes(details.requestCategory ?? '')
      )
        delete details.requestApp
      if (work.id === selectedId) selected = details
      const {
        brief: _brief,
        feedback: _feedback,
        draft: _draft,
        steeringRevision: _steer,
        acceptsViewAnswer: _acceptsViewAnswer,
        preview: _sample,
        view: _view,
        policy: _policy,
        invitations: _invitations,
        products: _products,
        choices: _choices,
        todos: _todos,
        attemptCount: _attemptCount,
        runStartedAt: _runStartedAt,
        verificationReasons: _verificationReasons,
        ...summary
      } = details
      if (items.length < 100) items.push(summary)
    }
    if (selectedId && !selected && !forChat)
      throw new AgentError('This assignment is no longer available. Refresh the list.')
    return { agent, protocol: 1, items, selected }
  }

  type Interpretation = Awaited<ReturnType<typeof interpretOwnerFeedback>>
  // Do not hold a notebook lock while waiting for a model. respond rechecks
  // the exact sample or draft revision before saving any interpretation.
  async function interpret(input: AssignmentCommand | ChatHandoff, turnId?: string) {
    if (input.action !== 'steer' && input.action !== 'revise') return
    if (input.action === 'steer' && input.app)
      return {
        direction: {
          scope: 'item' as const,
          answered: false,
          next: 'Consider this app feedback without treating it as approval.',
        },
        lesson: null,
      }
    const work = await store.get(input.id)
    if (
      !work ||
      !isAssignment(work) ||
      isHealthInvestigation(work) ||
      work.assignment?.awaitingGoAhead ||
      (turnId && work.history.some((entry) => entry.id === turnId))
    )
      return
    const current = await describe(work, await assignmentsActive(), input.revision)
    if ((input.action === 'steer' ? current.steeringRevision : current.revision) !== input.revision)
      throw new AgentError(changed)
    return interpretOwnerFeedback(current, input, store.interpretFeedback)
  }

  async function respond(
    agent: string,
    input: Exclude<AssignmentCommand | ChatHandoff, { action: 'assign' }>,
    plan: Interpretation | undefined,
    turnId?: string,
    retry = true,
  ): Promise<{ id: string; wake: boolean }> {
    const work = await store.get(input.id)
    if (!work || !isAssignment(work)) throw new AgentError('This assignment could not be found.')
    if (
      turnId &&
      (input.action === 'revise' || input.action === 'steer') &&
      work.history.some(
        (entry) => entry.id === turnId && entry.kind === input.action && entry.summary === input.feedback,
      )
    )
      return { id: work.id, wake: false }
    // The app is a versioned feedback target independent of any open question or draft.
    const appSlug = input.action === 'steer' ? input.app : undefined
    // Prior snapshot decisions may already be in transit when the server takes over the slug.
    // A new request to edit the app must still match the current registration.
    const itemEvent = input.action === 'steer' && input.item
    const app = appSlug
      ? await agentAppIndex(
          createAppsStore(path.join(store.stateDir, 'apps')),
          agent,
          itemEvent ? undefined : appLocal(store),
        ).get(appSlug)
      : undefined
    if (appSlug) {
      if (!app || app.workId !== work.id || (!itemEvent && app.revision !== input.revision))
        throw new AgentError('The app changed. Refresh it and review your selections before sending again.')
      if (work.state === 'paused')
        throw new AgentError('This assignment is paused. Resume it in Work before sending feedback.')
      const grant = await store.getGrant(work.id)
      if (
        work.assignment.awaitingGoAhead ||
        work.assignment.approvedDigest ||
        work.assignment.initiativeSource === 'health' ||
        !canCommissionMission(work) ||
        grant.mode === 'off' ||
        !grant.actionPolicies[draftActivity]
      )
        throw new AgentError('This assignment cannot accept feedback. Check its status in Work.')
    }
    const sampleCommand = (input.action === 'steer' && !app) || input.action === 'choose' || input.action === 'dismiss'
    const current = await describe(work, await assignmentsActive(), sampleCommand ? input.revision : undefined)
    const expected = sampleCommand ? current.steeringRevision : current.revision
    const invitation = sampleCommand && current.invitations?.some((i) => i.revision === input.revision)
    if (
      (!app && input.revision !== expected) ||
      ['approved', 'canceled'].includes(current.status) ||
      (current.status === 'completed' && !invitation && !app && input.action !== 'revise')
    )
      throw new AgentError(changed)
    const task = work.activities.find((a) => a.id === draftActivity)!
    const assignment = work.assignment!
    const at = now()
    let summary: string
    let wake = false
    if (input.action === 'pause' || input.action === 'resume') {
      const pause = input.action === 'pause'
      if (work.state !== (pause ? 'active' : 'paused') || (await store.getGrant(work.id)).mode === 'off')
        throw new AgentError(changed)
      work.state = pause ? 'paused' : 'active'
      await store.put({ ...work, updated: at }, work.revision)
      return { id: work.id, wake: !pause }
    }
    if (work.state === 'paused' && input.action !== 'cancel') throw new AgentError(changed)
    if (!app && assignment.progress && input.action !== 'dismiss') delete assignment.progress.waitForAction
    let selection: { index: number; choice: 'research' | 'pass' } | undefined
    let resolved = false
    let reply = current.preview
      ? [current.preview.summary, current.preview.report, current.preview.question].filter(Boolean).join('\n\n')
      : current.summary
    switch (input.action) {
      case 'approveApproach':
        if (!assignment.awaitingGoAhead || current.status !== 'waiting') throw new AgentError(changed)
        delete assignment.awaitingGoAhead
        task.state = 'ready'
        task.waitingFor = ''
        delete work.sky.waitingFor
        summary = 'Approved the proposed approach. Separate action approvals still apply.'
        wake = true
        break
      case 'dismiss':
        if (!invitation) throw new AgentError(changed)
        summary = 'Dismissed the request for feedback.'
        break
      case 'approve': {
        if (current.status !== 'review' || !current.draft) throw new AgentError(changed)
        const draftId = task.artifactIds.at(-1)
        const rawDraft = draftId
          ? await store.readArtifact(work, draftId).then(
              (file) => file.content,
              () => '',
            )
          : ''
        if (!rawDraft.trim()) throw new AgentError(changed)
        if (rawDraft.length > maxDraftChars)
          throw new AgentError(
            'This draft exceeds 24,000 characters and was truncated in the preview. Review and shorten it in the agent’s notebook before approving.',
          )
        delete assignment.completedDigest
        assignment.approvedDigest = hash(rawDraft)
        task.state = 'done'
        task.waitingFor = ''
        work.state = 'completed'
        summary = 'Approved draft ' + draftId + ' (' + assignment.approvedDigest + '). No publication authorized.'
        break
      }
      case 'cancel':
        work.state = 'canceled'
        task.state = 'canceled'
        summary = 'Canceled the assignment.'
        break
      case 'choose':
      case 'steer':
        // A response can reopen a verified result, never an approved draft or a start hold.
        if (input.action === 'choose') {
          const products = invitation ? current.products : undefined
          const product = products?.[input.index]
          if (!product || !products || current.choices?.some((c) => c.index === input.index))
            throw new AgentError(changed)
          selection = { index: input.index, choice: input.choice }
          resolved = (current.choices?.length ?? 0) + 1 === products.length
          reply = JSON.stringify({
            name: product.name,
            photo: product.photo,
            folder: product.folder,
            seller: product.seller.slice(0, 160),
          })
          summary =
            (input.choice === 'research' ? 'Research further' : 'Pass') +
            ' · ' +
            input.revision.slice(0, 12) +
            ' row ' +
            (input.index + 1) +
            '. No purchase authorized.'
        } else {
          if (!turnId || (!app && !current.steeringRevision)) throw new AgentError(changed)
          if (app) reply = app.title
          summary = input.feedback
        }
        if ((invitation || app) && ['completed', 'review'].includes(current.status)) {
          delete assignment.completedDigest
          delete task.actionVerification
          task.state = 'ready'
          task.waitingFor = ''
          work.state = 'active'
          delete work.sky.waitingFor
        }
        wake = task.state === 'ready' && !(app && assignment.progress?.waitForAction)
        break
      case 'retry':
      case 'revise':
        if (
          input.action === 'retry'
            ? current.status !== 'failed'
            : !['review', 'waiting', 'completed'].includes(current.status)
        )
          throw new AgentError(changed)
        if (input.action === 'revise') {
          if ('document' in input && input.document) assignment.document = input.document
          summary = input.feedback
          if (assignment.awaitingGoAhead) {
            task.waitingFor = proposedApproach(work.intent, undefined, input.feedback)
            break
          }
        } else {
          assignment.retries++
          summary = 'Requested another attempt.'
        }
        if (current.status === 'waiting' && plan?.direction.answered === false) break
        if (assignment.progress) assignment.progress.resumeAt = at
        delete assignment.completedDigest
        delete assignment.approvedDigest
        delete assignment.view
        delete task.actionVerification
        delete work.sky.error
        delete work.sky.waitingFor
        task.waitingFor = ''
        task.state = 'ready'
        work.state = 'active'
        wake = true
        break
    }
    if (wake) delete assignment.resourceWait
    const item = app && input.action === 'steer' ? input.item : undefined
    if (!item && (input.action === 'revise' || input.action === 'steer' || input.action === 'choose')) {
      const note = app ? `Feedback from app "${app.slug}" (selections only, no action approval):\n${summary}` : summary
      task.notes = [task.notes, note].filter(Boolean).join('\n\n')
      if (task.notes.length > 24000)
        throw new AgentError('Start a fresh brief. This assignment has reached its feedback limit.')
    }
    const requestTitle = app
      ? app.title
      : invitation
        ? current.preview?.question
        : current.status === 'waiting' && !current.awaitingGoAhead
          ? current.summary
          : ['review', 'waiting', 'failed'].includes(current.status) ||
              (input.action === 'cancel' && current.hasOpenInvitation)
            ? current.openQuestion || current.title
            : undefined
    work.history.push({
      id: turnId ?? randomUUID(),
      actor: 'human',
      kind: input.action,
      at,
      summary,
      ...(plan && { feedback: plan.direction }),
      ...(app && item && { appDecision: { slug: app.slug, ...item }, appRevision: input.revision }),
      ...(requestTitle && { requestTitle: requestTitle.slice(0, 240) }),
      ...(input.action === 'revise' && current.status === 'waiting' && { inReplyTo: current.summary }),
      ...(assignment.awaitingGoAhead && input.action === 'revise' && { proposalOnly: true }),
      ...(invitation && { invitation: input.revision, selection, resolved }),
      ...((input.action === 'steer' || input.action === 'choose') && { inReplyTo: reply }),
      activityId: draftActivity,
    })
    try {
      await store.put({ ...work, updated: at }, work.revision)
    } catch (error) {
      // A checkpoint can win the write race. Recheck the exact target and question under the
      // assignment lock, never rebase a draft decision or blindly overwrite another change.
      if (retry && (sampleCommand || app) && error instanceof WorkstreamError && error.status === 409)
        return respond(agent, input, plan, turnId, false)
      throw error
    }
    if (input.action === 'revise' || input.action === 'steer') {
      const lesson = plan?.lesson
      if (lesson) {
        await addAgentLesson(store.notebookRoot, {
          lesson,
          sourceAssignmentId: /^[a-zA-Z0-9_.-]{1,120}$/.test(work.id) ? work.id : undefined,
          now: at,
        }).catch(() => {
          // Best-effort learning capture: never block or fail the owner's revise or steer action.
        })
      }
    }
    return { id: work.id, wake }
  }

  return {
    profile: () => agentProfile(store),
    async requestHistory() {
      return (await store.list())
        .filter(isAssignment)
        .flatMap(assignmentHistory)
        .sort((a, b) => b.at - a.at)
        .slice(0, 50)
    },
    report,
    async summaries(records: WorkstreamRecord[]) {
      const running = records.length > 0 && (await assignmentsActive())
      return Promise.all(records.map((work) => describe(work, running, undefined, false)))
    },
    async details(id: string, sample?: string) {
      const item = await store.get(id)
      if (!item || !isAssignment(item)) return undefined
      return describe(item, await assignmentsActive(), sample)
    },
    async submit(agent: string, input: AssignmentCommand | ChatHandoff, turnId?: string, deferWake = false) {
      await store.initialize()
      const plan = await interpret(input, turnId)
      const { id, wake } = await withLock(path.join(store.stateDir, 'assignments.lock'), () =>
        input.action === 'assign' ? acceptAssignment(host, input) : respond(agent, input, plan, turnId),
      )
      // No request abort signal. Heartbeat owns recovery after a service restart.
      if (
        !deferWake &&
        (wake || input.action === 'approve' || input.action === 'cancel') &&
        (await assignmentsActive())
      ) {
        // Notify the agent after the change is durable. The record never selects a worker.
        const pending = host.wakeAgent?.(wake ? id : undefined)
        void pending?.catch(() => {
          // Heartbeat rechecks the saved assignment.
        })
      }
      return report(
        agent,
        id,
        false,
        input.action === 'choose' || (input.action === 'steer' && !plan?.direction.answered)
          ? input.revision
          : undefined,
      )
    },
  }
}
