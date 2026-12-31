import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { atomicWrite, hash, missing, readOptional, withLock } from '#lib/jobs/files.ts'
import { workstreamFile } from '#lib/workstreams/files.ts'
import { WorkstreamStore, workstreamNow } from '#lib/workstreams/store.ts'
import {
  Id,
  WorkstreamError,
  WorkstreamSchema,
  type Artifact,
  type Workstream,
  type WorkstreamRecord,
} from '#lib/workstreams/types.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import type { QuestionCategory } from '#universal/agentRequests.ts'
import { draftActivity, isAssignment } from './identity.ts'
import { AssignmentSettings } from './schema.ts'
import { RunSchema, type AssignmentGrant, type AssignmentRun } from './types.ts'

/** Assignments use the same document revisions and writer lock as day and project edits. */
export class AssignmentStore extends WorkstreamStore {
  agentConfigFile?: string
  upgradeWakes?: () => Promise<import('../appWake.ts').UpgradeWake[]>
  legacyAssignmentsPaused?: () => Promise<boolean>
  interpretFeedback?: import('#lib/agents/feedback.ts').FeedbackInterpreter
  requestReviews?: import('#lib/agents/requestReviewWorker.ts').RequestReviewJobs
  operationStatus?: (id: string) => Promise<import('#lib/agents/maintenance/health.ts').OperationStatus>
  readShared?: import('#lib/agents/collectionSources.ts').ReadShared
  sharedSources: (
    query: string,
    preferred?: string,
  ) => Promise<import('#lib/agents/collectionSources.ts').SharedSource[]> = async () => []

  async getGrant(id: string): Promise<AssignmentGrant> {
    await this.initialize()
    Id.parse(id)
    const raw = await readOptional(path.join(this.stateDir, 'permissions', `${id}.json`))
    const settings = AssignmentSettings.parse(raw ? JSON.parse(raw) : {})
    const revision = hash(raw ?? '')
    return {
      mode: settings.mode,
      instruction: settings.instruction,
      reviewEveryHours: settings.reviewEveryHours,
      maxRunsPerDay: settings.maxRunsPerDay,
      maxRunsTotal: settings.maxRunsTotal,
      decisionPolicies: settings.decisionPolicies,
      actionPolicies: settings.actionPolicies,
      ...(typeof settings.migratedFrom === 'string' && { migratedFrom: settings.migratedFrom }),
      revision,
    }
  }

  /** Authority comes from owner controls or the assignment handoff policy. Never derive it from model output. */
  async configureSky(
    id: string,
    input: AssignmentSettings,
    revision: string,
    migrateFrom?: string,
  ): Promise<WorkstreamRecord> {
    await this.initialize()
    return withLock(path.join(this.stateDir, 'write.lock'), async () => {
      const current = await this.get(id)
      if (!current || !isAssignment(current)) throw new WorkstreamError('Agent assignment not found.', 404)
      if (current.revision !== revision)
        throw new WorkstreamError('The assignment changed. Reload before changing its permissions.', 409)
      const settings = AssignmentSettings.parse(input)
      const previousGrant = await this.getGrant(id)
      if (
        migrateFrom &&
        (!current.assignment || previousGrant.mode === 'off' || previousGrant.revision !== migrateFrom)
      )
        throw new WorkstreamError('The assignment permissions changed during the update. Sky will retry.', 409)
      for (const [activityId, policy] of Object.entries(settings.actionPolicies)) {
        const activity = current.activities.find((entry) => entry.id === activityId)
        if (!activity || activity.kind !== 'action' || activity.subworkstreamId)
          throw new WorkstreamError('Deliverable completion must refer to an existing action.')
        if (policy.requiredSourceIds.some((sourceId) => !current.sources.some((source) => source.id === sourceId)))
          throw new WorkstreamError('Select existing assignment sources for deliverable verification.')
        if (
          !policy.activityTitle ||
          JSON.stringify(policy) !== JSON.stringify(previousGrant.actionPolicies[activityId])
        )
          policy.activityTitle = activity.title
      }
      // Revoke before applying owner edits. An upgrade only replaces a generated handoff.
      // Keep the old restrictions in force until the new record and grant are both durable.
      const file = path.join(this.stateDir, 'permissions', `${id}.json`)
      if (!migrateFrom) await atomicWrite(file, JSON.stringify({ ...settings, mode: 'off' }))
      const saved = await this.save(path.join(this.contentRoot, current.path), {
        ...current,
        sky: settings,
        updated: workstreamNow(),
      })
      await atomicWrite(
        file,
        JSON.stringify({
          ...(migrateFrom && { migratedFrom: migrateFrom }),
          mode: settings.mode,
          instruction: settings.instruction,
          reviewEveryHours: settings.reviewEveryHours,
          maxRunsPerDay: settings.maxRunsPerDay,
          maxRunsTotal: settings.maxRunsTotal,
          decisionPolicies: settings.decisionPolicies,
          actionPolicies: settings.actionPolicies,
        }),
      )
      return saved
    })
  }

  // Call inside the writer lock. The owner may have replied, paused or revoked access during the turn.
  private async forAgentWrite(id: string, revision: string, grantRevision: string) {
    const current = await this.get(id)
    if (!current || !isAssignment(current)) throw new WorkstreamError('Agent assignment not found.', 404)
    const grant = await this.getGrant(id)
    if (grant.revision !== grantRevision || grant.mode === 'off')
      throw new WorkstreamError('The assignment permissions changed while this work was being prepared.', 409)
    if (current.revision !== revision || !['active', 'completed'].includes(current.state))
      throw new WorkstreamError('The assignment changed while the agent was preparing its next step.', 409)
    return current
  }

  // Completed work can still have an open question. Allow only an appended receipt on that record.
  async withdrawRequest(
    work: WorkstreamRecord,
    grant: string,
    request: { id: string; question: string; category: QuestionCategory; reason: string; at: string },
  ) {
    await this.initialize()
    return withLock(path.join(this.stateDir, 'write.lock'), async () => {
      const current = await this.forAgentWrite(work.id, work.revision, grant)
      current.history.push({
        id: randomUUID(),
        at: request.at,
        actor: 'sky',
        kind: 'request',
        activityId: draftActivity,
        summary: request.reason,
        inReplyTo: request.question,
        requestChange: { id: request.id, category: request.category, action: 'withdraw' },
      })
      current.updated = request.at
      return this.save(path.join(this.contentRoot, current.path), current, false)
    })
  }

  /** The final permission and revision check shares the writer lock with the local effect. */
  async commitRunEffect(
    next: Workstream,
    expectedRevision: string,
    expectedGrantRevision: string,
    artifact?: Artifact,
    content?: string,
  ): Promise<WorkstreamRecord> {
    await this.initialize()
    return withLock(path.join(this.stateDir, 'write.lock'), async () => {
      if (next.deletion !== undefined) throw new WorkstreamError('An assignment cannot delete itself.')
      if (!isAssignment(next)) throw new WorkstreamError('Agent assignment not found.', 404)
      const current = await this.forAgentWrite(next.id, expectedRevision, expectedGrantRevision)
      if (current.state !== 'active')
        throw new WorkstreamError('The assignment changed while the agent was preparing its next step.', 409)
      const work = this.syncParticipation(
        WorkstreamSchema.parse({ ...next, creationOperationId: current.creationOperationId }),
        current,
      )
      await this.validate(work, (await this.records()).items, current)
      if (artifact && content !== undefined) await this.saveArtifact(work.id, artifact, content)
      return this.save(path.join(this.contentRoot, current.path), work)
    })
  }

  async putRun(input: AssignmentRun): Promise<void> {
    await this.initialize()
    return withLock(path.join(this.stateDir, 'write.lock'), () => this.saveRun(input))
  }

  private async saveRun(input: AssignmentRun): Promise<void> {
    const run = RunSchema.parse(input)
    const work = await this.get(run.workstreamId)
    if (!work || !isAssignment(work)) throw new WorkstreamError('Agent assignment not found.', 404)
    const file = await workstreamFile(
      this.contentRoot,
      path.join(this.contentRoot, path.dirname(work.path), 'runs', `${run.id}.md`),
    )
    await atomicWrite(file, new Document(run, `${run.summary}\n`).toMarkdown())
  }

  /** Reports can reuse an inventory record instead of scanning every document again per row. */
  async runs(id: string | WorkstreamRecord): Promise<AssignmentRun[]> {
    const work = typeof id === 'string' ? await this.get(id) : id
    if (!work) return []
    const folder = await workstreamFile(this.contentRoot, path.join(this.contentRoot, path.dirname(work.path), 'runs'))
    let entries
    try {
      entries = await readdir(folder, { withFileTypes: true })
    } catch (error) {
      if (missing(error)) return []
      throw error
    }
    const result: AssignmentRun[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const text = await readOptional(await workstreamFile(this.contentRoot, path.join(folder, entry.name)))
      if (text) result.push(RunSchema.parse(Document.fromMarkdown(text).yaml))
    }
    return result.sort((a, b) => b.started.localeCompare(a.started))
  }
}
