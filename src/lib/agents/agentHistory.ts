import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { atomicWrite, hash, missing, readOptional } from '#lib/jobs/files.ts'
import { ItemDecision } from '#lib/views/decisions.ts'
import { AppSlug, RequestApp } from '#lib/views/schema.ts'
import { Id, WorkstreamError } from '#lib/workstreams/types.ts'
import { questionCategories, type QuestionCategory } from '#universal/agentRequests.ts'
import { workPolicy } from './managedGuest.ts'
import {
  assignmentContext,
  canCommissionMission,
  draftActivity,
  effortLimit,
  isAssignment,
  isHealthInvestigation,
  lastOwnerAction,
  openPreviews,
  workRequest,
} from './work/assignment.ts'
import type { AssignmentActions } from './work/assignmentActions.ts'
import { agentWorkspaceKey, assignmentWorkspaceKey, workspace } from './work/assignmentWorkspace.ts'
import { deliverable, submitDeliverable } from './work/deliverable.ts'
import type { AssignmentStore } from './work/store.ts'
import { adoptMissions } from './work/terminalAssignment.ts'
import type { AssignmentRecord, AssignmentRun } from './work/types.ts'

// Keep the paths of live servers and interrupted coding sessions stable. A Work ID here
// identifies the source of an import. It is never a job queue or a tool destination.
export const shareProgress = z.strictObject({
  id: Id,
  summary: z.string().trim().min(1).max(1200),
  question: z.string().trim().min(1).max(1000).optional(),
  category: z.enum(questionCategories).optional(),
  app: RequestApp.optional(),
})
const decision = ItemDecision.extend({ slug: AppSlug })
const importedSpace = z.object({
  source: Id,
  key: z.string().regex(/^[a-f0-9]{64}$/),
  held: z.string().optional(),
  decisions: z.array(decision),
  instructions: z.string(),
  progress: z.string().optional(),
})
const spaces = z.array(importedSpace)
type Space = z.infer<typeof importedSpace>
type Request = {
  question: string
  category: QuestionCategory
  kind: 'question' | 'review' | 'feedback'
  app?: z.infer<typeof RequestApp>
  at: string
}
export type AgentHistory = Awaited<ReturnType<typeof agentHistory>>

function decisions(work: AssignmentRecord) {
  const items = new Map<string, z.infer<typeof decision>>()
  for (const entry of work.history) {
    if (entry.kind !== 'steer' || entry.actor !== 'human' || !entry.appDecision) continue
    const parsed = decision.safeParse(entry.appDecision)
    if (!parsed.success) continue
    const key = JSON.stringify([parsed.data.slug, parsed.data.id])
    if (parsed.data.value === null) items.delete(key)
    else items.set(key, parsed.data)
  }
  return [...items.values()]
}

async function exists(path: string) {
  return stat(path).then(
    () => true,
    (error) => {
      if (!missing(error)) throw error
      return false
    },
  )
}

// Invoked under the same turn lock from Chat and Heartbeat. Imports are idempotent even
// if the guest dies between journal writes and the final index write.
export async function agentHistory(store: AssignmentStore, duty: string, actions: AssignmentActions) {
  if (!store.agentConfigFile) throw new WorkstreamError('The agent needs its local configuration.')
  const local = dirname(store.agentConfigFile)
  const index = join(local, 'agent-workspaces.json')
  const raw = await readOptional(index)
  const directory = new Map<string, Space>((raw ? spaces.parse(JSON.parse(raw)) : []).map((s) => [s.key, s]))
  const requests = new Map<string, { work: AssignmentRecord; item: Request; grant: string }>()
  const links = new Map<string, { work: AssignmentRecord; grant: string; held?: string }>()
  const inputs = new Map<string, string[]>()
  const policy = workPolicy(store.agentConfigFile)
  const approved: string[] = []
  const watched = new Set<string>()
  const records = [] as Array<{
    id: string
    title: string
    held?: string
    direction: ReturnType<typeof assignmentContext>['ownerDirection']
    answers: ReturnType<typeof assignmentContext>['clarifications']
    notes?: string
  }>
  // Include our own newly posted questions in this turn's checkpoint. Asking for help isn't new input.
  function rememberRequests(work: AssignmentRecord, grant: string, runs: AssignmentRun[] = []) {
    if (work.state !== 'active' && work.state !== 'completed') return
    if (work.assignment.awaitingGoAhead || work.assignment.approvedDigest) return
    const ask = workRequest(work)
    if (ask && !ask.withdrawal) {
      const { question, category, app, at } = ask
      requests.set(ask.id, {
        work,
        grant,
        item: { question, category, app, at, kind: ask.review ? 'review' : 'question' },
      })
    }
    if (isHealthInvestigation(work)) return
    for (const { revision, preview, at, products } of openPreviews(work, runs)) {
      if (!preview.question) continue
      requests.set(revision, {
        work,
        grant,
        item: {
          question: preview.question,
          category: preview.category ?? (products?.length ? 'decision' : 'question'),
          kind: 'feedback',
          app: preview.app,
          at,
        },
      })
    }
  }
  for (const work of await store.list()) {
    if (!isAssignment(work)) continue
    const id = work.id
    const grant = await store.getGrant(id)
    const investigation = isHealthInvestigation(work)
    const runs = investigation ? [] : await store.runs(work)
    if (grant.mode !== 'off') rememberRequests(work, grant.revision, runs)
    // A request from an earlier investigation grants no authority over its workspace or actions.
    if (investigation) continue
    const brief = work.assignment.requestHash
    const key = assignmentWorkspaceKey(id, brief)
    const { ownerDirection, clarifications, approachApproved } = assignmentContext(work, policy)
    const held =
      work.state === 'paused' || work.state === 'canceled' || grant.mode === 'off'
        ? 'Paused or canceled by the owner.'
        : work.assignment.awaitingGoAhead || (policy.checkFirst && !approachApproved)
          ? 'Waiting for the owner to approve the approach.'
          : grant.mode !== 'drive' || !canCommissionMission(work)
            ? 'This request does not authorize execution.'
            : effortLimit(grant, runs, store.today(), store)
    if (work.state === 'active') {
      records.push({
        id,
        title: work.title,
        held,
        direction: ownerDirection,
        answers: clarifications,
        notes: work.assignment.progress?.notes.slice(-1400),
      })
      if (!held && approachApproved) {
        approved.push(id)
        if (policy.checkFirst) watched.add(key)
      }
    }
    const ownerRevision = lastOwnerAction(work)
    const previous = directory.get(key)
    const choices = decisions(work)
    if (!previous) {
      await actions.adopt(store.stateDir, { id, brief })
      await adoptMissions(local, duty, store.stateDir, work, key)
    }
    if (
      previous ||
      choices.length ||
      (await exists(join(local, 'workspaces', key))) ||
      (await exists(join(store.stateDir, id + '.terminal.json'))) ||
      (await exists(join(store.stateDir, id + '.actions.json')))
    ) {
      directory.set(key, {
        source: id,
        key,
        held,
        decisions: choices,
        instructions: work.intent,
        progress: work.assignment.progress?.notes,
      })
    }
    links.set(key, { work, grant: grant.revision, held })
    if (held || work.state !== 'active') continue
    inputs.set(id, [key, ownerRevision ?? '', grant.revision])
  }
  const serialized = JSON.stringify([...directory.values()])
  if ((raw || directory.size) && raw !== serialized) await atomicWrite(index, serialized, { sync: true })
  async function current(key: string) {
    const link = links.get(key)
    if (!link) return true
    const live = await store.get(link.work.id)
    return live?.revision === link.work.revision && (await store.getGrant(link.work.id)).revision === link.grant
  }
  async function use(key: string) {
    if (!(await current(key)))
      throw new WorkstreamError('The owner changed the instructions. Check the latest permissions.')
    if (links.has(key)) watched.add(key)
  }
  function access(key: string) {
    if (key === agentWorkspaceKey) return workspace(local, key)
    const space = directory.get(key)
    if (!space || space.held) throw new WorkstreamError(space?.held ?? 'Unknown agent workspace.')
    return workspace(local, key)
  }
  const available = (key: string) => key === agentWorkspaceKey || (directory.has(key) && !directory.get(key)?.held)
  return {
    // Offer newly visible requests to an idle agent once, including on upgrade. Save the remaining
    // set after withdrawals so an unchanged backlog never generates work on every Heartbeat.
    get version() {
      const open = [...requests.keys()].map((id) => [id])
      return hash(JSON.stringify([...inputs.values(), ...open].sort(([a], [b]) => a.localeCompare(b))))
    },
    spaces: [...directory.values()].map(({ key, instructions, progress, held }) => ({
      key,
      directory: workspace(local, key).directory,
      instructions: instructions.slice(0, 640),
      progress: progress?.slice(-1400),
      held,
    })),
    access,
    use,
    records,
    approved,
    async unchanged() {
      for (const key of watched) if (!(await current(key))) return false
      return true
    },
    available,
    appFiles(slug: string, key: string | undefined, link: string | undefined, _published: boolean) {
      // Only old snapshots lack a workspace. The app registration is authoritative once migrated.
      const space = key ?? (link && [...directory.values()].find((s) => s.source === link)?.key) ?? agentWorkspaceKey
      const prior = directory.get(space)
      const selected = (prior?.decisions ?? [])
        .filter((d) => d.slug === slug)
        .map(({ id, title, value }) => ({ id, title, value }))
      return { workspace: available(space) ? access(space) : undefined, link, selected, source: prior?.source }
    },
    async submit(input: z.infer<typeof deliverable>, options: Parameters<typeof submitDeliverable>[4]) {
      const link = [...links.values()].find(({ work }) => work.id === input.id)
      if (!link || link.held) return { error: link?.held ?? 'Choose an active commitment.' }
      const result = await submitDeliverable(store, link.work, link.grant, input, options)
      if (link.work.state === 'completed') inputs.delete(link.work.id)
      rememberRequests(link.work, link.grant)
      return result
    },
    async report(
      { id, summary, question, category = question ? 'question' : undefined, app }: z.infer<typeof shareProgress>,
      at: string,
    ) {
      const link = [...links.values()].find(({ work }) => work.id === id)
      if (!link || link.work.state !== 'active' || link.held)
        return { error: link?.held ?? 'Choose an active commitment.' }
      if (!question && (app || category)) return { error: 'Attach an app or category only to a question.' }
      const { work, grant } = link
      const next = structuredClone(work)
      const last = next.history.at(-1)
      if (
        last?.actor === 'sky' &&
        last.kind === 'progress' &&
        last.summary === summary &&
        last.inReplyTo === question &&
        JSON.stringify(last.heldApp) === JSON.stringify(app) &&
        last.heldCategory === category
      )
        return { saved: true }
      next.history.push({
        id: randomUUID(),
        at,
        actor: 'sky',
        kind: 'progress',
        activityId: draftActivity,
        summary,
        ...(question && { inReplyTo: question, keepQuestion: true, heldCategory: category, heldApp: app }),
      })
      next.updated = at
      next.sky.lastSummary = summary
      delete next.sky.error
      const updated = await store.commitRunEffect(next, work.revision, grant)
      Object.assign(work, updated)
      if (question) rememberRequests(work, grant)
      return { saved: true }
    },
    openRequests: () =>
      [...requests].map(([id, { work, item }]) => ({
        id,
        title: work.title,
        ...item,
        question: item.question.slice(0, 1000),
      })),
    async withdraw(id: string, reason: string, at: string) {
      const request = requests.get(id)
      if (!request) return { error: 'Choose a current request from openRequests.' }
      const { work, item, grant } = request
      if (item.kind !== 'feedback' && workRequest(work)?.id !== id)
        return { error: 'This request changed. Check the latest request before withdrawing it.' }
      const updated = await store.withdrawRequest(work, grant, {
        id,
        question: item.question,
        category: item.category,
        reason,
        at,
      })
      Object.assign(work, updated)
      requests.delete(id)
      return { withdrawn: true }
    },
  }
}
