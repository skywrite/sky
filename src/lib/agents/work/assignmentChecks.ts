import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { SharedSource, SharedPassage } from '#lib/agents/collectionSources.ts'
import { rejectionFrom } from '#lib/agents/inference/rejection.ts'
import { changeState } from '#lib/agents/maintenance/diagnosis.ts'
import type { WorkPolicy } from '#lib/agents/workPolicy.ts'
import { hash } from '#lib/outbox/files.ts'
import type { AppsStore } from '#lib/views/apps.ts'
import { ItemDecision } from '#lib/views/decisions.ts'
import { WorkstreamError, type Activity, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import { temporary, waitedEnough } from '#shared/models/Chat/ChatEngine/streamRetry.ts'
import { verifyActionArtifact, type ActionVerification } from './actionOutcome.ts'
import type { ActionAssessor } from './ai.ts'
import { assignmentContext, assignmentSources, isHealthInvestigation, repairIncident } from './assignment.ts'
import type { AssignmentActions } from './assignmentActions.ts'
import { plannedTodos, readyTodos, type AssignmentAnswer } from './assignmentProgress.ts'
import { executionGaps } from './assignmentProof.ts'
import type { AssignmentWorkspace } from './assignmentWorkspace.ts'
import type { AssignmentStore } from './store.ts'
import type { AssignmentTerminal } from './terminalAssignment.ts'
import type { AssignmentPreview, AssignmentGrant } from './types.ts'

// Only the caller can register an independent observation. Never execute model-supplied checks.
export type OutcomeProbe = (draft: string, signal: AbortSignal) => Promise<{ verified: boolean; evidence: string }>

export type AssignmentChecks = ReturnType<typeof assignmentChecks>

/** The same exact draft, policy and evidence must pass both the model-facing check and the commit boundary. */
export function assignmentChecks(options: {
  work: WorkstreamRecord
  activity: Activity
  grant: AssignmentGrant
  now: string
  runId: string
  assess: ActionAssessor
  signal: AbortSignal
  terminal?: AssignmentTerminal
  workspace?: AssignmentWorkspace
  actions?: AssignmentActions
  apps?: AppsStore
  agentOwner?: { key: string; name: string }
  workPolicy?: WorkPolicy
  steps?: number
  preview?: AssignmentPreview
  openRequests?: { id: string; question: string; app?: AssignmentPreview['app'] }[]
  withdraw?: (id: string, reason: string) => void
  share?: (preview: AssignmentPreview) => Promise<void>
  checkCurrent?: () => Promise<void>
  interrupted?: (answer: Pick<AssignmentAnswer, 'summary' | 'draft' | 'todos'>) => void
  probe?: OutcomeProbe
  linked?: SharedSource[]
  shared: SharedSource[]
  search: AssignmentStore['sharedSources']
  readShared?: AssignmentStore['readShared']
  artifacts: { id: string; content: string; error?: string; truncated: boolean }[]
}) {
  const { work, activity, grant, now, runId, assess, signal, terminal, shared, search, artifacts } = options
  const policy = grant.actionPolicies[activity.id]
  const preferred = work.assignment?.initiativeSource
  const repairing = repairIncident(work)
  const linked = options.linked ?? []
  const queries = new Map<string, SharedSource[]>()
  const opened = new Map<string, SharedPassage[]>()
  const cache = new Map<string, ActionVerification>()
  const recalled = new Map<string, ReturnType<AssignmentTerminal['evidence']>[number]>()
  const sources = () => {
    const docs = new Map([...linked, ...shared].map((s) => [s.id, s]))
    for (const hits of queries.values()) {
      for (const hit of hits) if (!docs.has(hit.id)) docs.set(hit.id, hit)
    }
    for (const [id, parts] of opened) {
      const first = parts[0]
      const continuous = parts.every((p, i) => (i ? p.offset === parts[i - 1].next : p.offset === 0))
      docs.set(id, {
        id,
        title: first.title,
        version: first.version,
        content: parts.map((p) => p.content).join(continuous ? '' : '\n…\n'),
        truncated: !!first.partial || !continuous || parts.at(-1)?.next !== undefined,
      })
    }
    return [
      ...assignmentSources(work),
      ...docs.values(),
      ...recalled.values(),
      ...(terminal?.evidence() ?? []),
      ...(options.actions?.evidence() ?? []),
    ]
  }
  type Todos = AssignmentAnswer['todos']
  const reviewKey = (content: string, todos?: Todos, summary?: string) =>
    hash(JSON.stringify([content, todos, summary, sources()]))
  return {
    terminal,
    workId: work.id,
    appChoices(slug: string) {
      const values = new Map<string, z.infer<typeof ItemDecision>>()
      const schema = ItemDecision.extend({ slug: z.literal(slug) })
      for (const entry of work.history) {
        if (entry.kind !== 'steer' || entry.actor !== 'human' || !entry.appDecision) continue
        const choice = schema.safeParse(entry.appDecision)
        if (!choice.success) continue
        const { id, title, value } = choice.data
        if (value === null) values.delete(id)
        else values.set(id, { id, title, value })
      }
      return [...values.values()]
    },
    workspace: options.workspace,
    apps: options.apps,
    agentOwner: options.agentOwner,
    steps: options.steps,
    workPolicy: options.workPolicy,
    actions: options.actions,
    preview: options.preview,
    openRequests: options.openRequests,
    withdraw: options.withdraw,
    share: options.share,
    checkCurrent: options.checkCurrent,
    hasReady: (todos?: Todos) =>
      !isHealthInvestigation(work) && readyTodos(work, todos, options.actions?.pending).length > 0,
    canReview: (content: string, todos?: Todos, summary?: string) =>
      cache.size < (options.steps ?? 4) || cache.has(reviewKey(content, todos, summary)),
    criteria: policy.successCriteria,
    artifacts: artifacts.map((a) => a.id),
    references: linked.map(({ id, title }) => ({ id, title })),
    read(id: string) {
      const hit = artifacts.find((a) => a.id === id) ?? sources().find((s) => s.id === id)
      if (hit || !terminal || !/^terminal-\d+$/.test(id)) return hit
      const earlier = terminal.evidence(true).find((s) => s.id === id)
      if (earlier) recalled.set(id, earlier)
      return earlier
    },
    async passage(id: string, offset: number) {
      const hit = sources().find((s) => s.id === id)
      if (!hit || !id.startsWith('shared-') || !options.readShared) return
      const page = await options.readShared(id, hit.version, offset)
      if (!page) return
      const prior = opened.get(id) ?? []
      opened.set(
        id,
        [...prior.filter((p) => p.offset !== offset), page].sort((a, b) => a.offset - b.offset),
      )
      return page
    },
    async research(query: string) {
      const words = query
        .toLowerCase()
        .split(/\s+/)
        .filter((word) => word.length > 2)
      const local = linked
        .filter((doc) => words.some((word) => (doc.title + ' ' + doc.content).toLowerCase().includes(word)))
        .slice(0, 3)
      const saved = queries.get(query)
      if (saved) return [...local, ...saved]
      if (queries.size >= (options.steps ?? 3))
        return { error: 'Research budget reached. Review the evidence already collected.' }
      const hits = await search(query)
      queries.set(query, hits)
      return [...local, ...hits]
    },
    async assertFresh() {
      for (const [id, parts] of opened) {
        if (!(await options.readShared?.(id, parts[0].version, 0)))
          throw new WorkstreamError('A shared document changed or was revoked. Refresh the evidence.', 409)
      }
      for (const [query, hits] of queries) {
        if (JSON.stringify(await search(query)) !== JSON.stringify(hits))
          throw new WorkstreamError('The research sources changed. Retry the assignment with the latest evidence.', 409)
      }
    },
    async verify(content: string, todos?: Todos, summary?: string) {
      signal.throwIfAborted()
      const journal = await terminal?.recover()
      await options.actions?.recover()
      const evidence = sources()
      const assignmentTodos = plannedTodos(work, todos)
      const key = reviewKey(content, todos, summary)
      const previous = cache.get(key)
      if (previous) return previous
      const observation = await options.probe?.(content, signal)
      if (observation)
        evidence.push({ id: 'independent-check', content: observation.evidence, version: hash(observation.evidence) })
      const terminalEvidence = terminal?.evidence() ?? []
      const requiredSourceIds = [
        ...new Set([
          ...policy.requiredSourceIds,
          ...(observation ? ['independent-check'] : []),
          ...terminalEvidence.map((s) => s.id),
          ...(options.actions?.evidence().map((s) => s.id) ?? []),
          ...(preferred ? [preferred] : []),
        ]),
      ]
      const assessDraft = async (verificationFeedback?: string[]) => {
        const assessment = await assess(
          {
            now,
            activity: { title: activity.title, outcome: activity.outcome, notes: activity.notes },
            successCriteria: policy.successCriteria,
            requiredSourceIds,
            artifact: { title: work.title, content },
            sources: evidence,
            summary,
            assignmentTodos,
            progress: work.assignment?.progress,
            missions: terminal?.coverage(),
            receipts: options.actions?.receipts(),
            ...(verificationFeedback && { verificationFeedback }),
            ...assignmentContext(work, options.workPolicy),
          },
          signal,
        )
        return verifyActionArtifact({
          activity,
          policy: { ...policy, requiredSourceIds },
          assessment,
          content,
          sources: evidence,
          runId,
          now,
          policyRevision: grant.revision,
        })
      }
      let checked: ActionVerification
      try {
        try {
          checked = await assessDraft()
        } catch (error) {
          if (rejectionFrom(error)?.retryable === false || !temporary(error) || waitedEnough(error)) throw error
          await delay(400, undefined, { signal })
          await options.checkCurrent?.()
          checked = await assessDraft()
        }
        // The repair report is generated from the journal. A missing citation can be
        // corrected by the reviewer without starting the terminal or changing that report.
        if (
          repairing &&
          observation?.verified &&
          checked.outcome === 'needs_review' &&
          !checked.requiresOwnerReview &&
          !checked.requiresExternalResult &&
          (checked.satisfied || checked.missingInputs.length)
        ) {
          await options.checkCurrent?.()
          const fresh = await options.probe?.(content, signal)
          if (fresh?.verified && fresh.evidence === observation.evidence) checked = await assessDraft(checked.reasons)
          else checked.reasons.push('The original operation could no longer be verified.')
        }
      } catch (error) {
        if ((temporary(error) || signal.aborted) && summary) options.interrupted?.({ draft: content, summary, todos })
        signal.throwIfAborted()
        if (temporary(error) || rejectionFrom(error) || error instanceof WorkstreamError) throw error
        throw new WorkstreamError(
          'The independent draft check failed. Check the Reasoning model in the agent’s settings and retry.',
        )
      }
      const assessment = checked
      const unfinished = assignmentTodos.filter((t) => !t.done)
      if (unfinished.length) {
        checked.outcome = 'needs_review'
        checked.reasons.push(
          'Finish the remaining assignment to-dos. ' +
            unfinished
              .slice(0, 3)
              .map((t) => t.title)
              .join(', '),
        )
      }
      if (!isHealthInvestigation(work)) {
        const gaps = executionGaps(
          work.intent + '\n' + activity.notes,
          content + '\n' + (summary ?? ''),
          assessment,
          options.actions?.receipts() ?? [],
          assignmentTodos.flatMap((t) => (t.effect ? [t.effect] : [])),
        )
        if (gaps.length) {
          checked.outcome = 'needs_review'
          checked.requiresExternalResult = true
          checked.reasons.push(...gaps.slice(0, 5))
        }
      }
      const outstanding = options.actions?.outstanding() ?? []
      if (outstanding.length) {
        checked.outcome = 'needs_review'
        checked.requiresExternalResult = true
        checked.reasons.push(
          'Check outstanding actions before completion. ' +
            outstanding
              .slice(0, 3)
              .map(({ op, state, reference }) => [op, state, reference].filter(Boolean).join(' '))
              .join(', '),
        )
      }
      const latest = journal?.missions.at(-1)
      const last = latest?.result
      if (repairing && !observation?.verified) {
        checked.outcome = 'needs_review'
        checked.reasons.push('Sky has not confirmed a successful retry for this incident.')
      }
      if (preferred === 'health' && !repairing && !latest) {
        checked.outcome = 'needs_review'
        checked.reasons.push('Check the current guest health with the terminal before reporting a diagnosis.')
      }
      if (
        preferred === 'health' &&
        !repairing &&
        journal?.missions.some((entry) => changeState(entry.result) !== 'none')
      ) {
        checked.outcome = 'needs_review'
        checked.reasons.push(
          'The terminal reported changes during a read-only investigation. Review the changes with the owner.',
        )
      }
      if (observation && !observation.verified) {
        checked.outcome = 'needs_review'
        checked.reasons.push(observation.evidence)
      }
      if (journal?.missions.some((m) => !m.result)) {
        checked.outcome = 'needs_review'
        checked.reasons.push('An interrupted mission has no result. Check for partial changes before continuing.')
      }
      // Investigations have their own verification protocol.
      if (terminal && !isHealthInvestigation(work)) {
        const all = terminal.evidence(true)
        const instructions = [work.intent, activity.notes].join('\n')
        const resolvingSources = evidence.filter(
          (s) =>
            !s.id.startsWith('terminal-') &&
            !['brief', 'profile', 'heartbeat', 'health'].includes(s.id) &&
            !('error' in s && s.error) &&
            s.version !== 'unavailable',
        )
        const forbidSkip = instructions
          .split(/[.?!\n]/)
          .some((sentence) => /\b(?:not|never|don't)\b.{0,40}\b(?:skip|omit|ignore|set aside)\b/i.test(sentence))
        for (const mission of all.filter((m) => m.outcome !== 'completed')) {
          const settled = assessment.resolvedMissions?.some((r) => {
            if (r.id !== mission.id) return false
            if (r.by === 'owner')
              return instructions
                .split(/[.?!\n]/)
                .some(
                  (sentence) =>
                    sentence.includes(r.quote) &&
                    /\b(skip|omit|ignore|set aside)\b/i.test(r.quote) &&
                    !/\b(?:not|never|don't)\b/i.test(sentence),
                )
            if (r.by.startsWith('terminal-'))
              return all.some((m) => m.id === r.by && m.outcome === 'completed' && m.content.includes(r.quote))
            return resolvingSources.some((s) => s.id === r.by && s.content.includes(r.quote))
          })
          const permitted =
            mission.outcome === 'blocked' &&
            instructions
              .split(/[.?!\n]/)
              .some(
                (sentence) =>
                  /\b(?:skip|omit|set aside)\b.{0,80}\b(?:unavailable|blocked|missing|inaccessible)\b/i.test(
                    sentence,
                  ) && !/\b(?:not|never|don't)\b/i.test(sentence),
              )
          const disclosed =
            mission.outcome === 'blocked' &&
            !repairing &&
            preferred !== 'health' &&
            !forbidSkip &&
            assessment.satisfied &&
            !assessment.requiresExternalResult &&
            assessment.missingInputs.length === 0 &&
            (assessment.sourceEvidence.some(
              (e) => e.sourceId === mission.id && mission.content.includes(e.quote) && content.includes(e.quote),
            ) ||
              Boolean(
                assessment.resolvedMissions?.some(
                  (r) =>
                    r.id === mission.id && (r.by === mission.id || r.by === 'disclosed') && content.includes(r.quote),
                ),
              ))
          if (!settled && !permitted && !disclosed && !observation?.verified) {
            checked.outcome = 'needs_review'
            checked.reasons.push(
              mission.id + ' is ' + mission.outcome + '. Cite the resolving check or an owner-authorized exception.',
            )
          }
        }
      } else if (last && last.outcome !== 'completed' && !(last.outcome === 'partial' && observation?.verified)) {
        checked.outcome = 'needs_review'
        checked.reasons.push('Terminal work is ' + last.outcome + '. ' + last.outstanding.join(' '))
      }
      cache.set(key, checked)
      return checked
    },
  }
}
