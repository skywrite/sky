import type { SharedSource, SharedPassage } from '#lib/agents/collectionSources.ts'
import { hash } from '#lib/outbox/files.ts'
import { verifyActionArtifact, type ActionVerification } from './actionOutcome.ts'
import type { ActionAssessor } from './ai.ts'
import { assignmentContext, assignmentSources, repairIncident } from './assignment.ts'
import type { AssignmentActions } from './assignmentActions.ts'
import type { WorkstreamStore } from './store.ts'
import type { AssignmentTerminal } from './terminalAssignment.ts'
import {
  WorkstreamError,
  type Activity,
  type AssignmentPreview,
  type SkyGrant,
  type WorkstreamRecord,
} from './types.ts'

// Only the caller can register an independent observation. Never execute model-supplied checks.
export type OutcomeProbe = (draft: string, signal: AbortSignal) => Promise<{ verified: boolean; evidence: string }>

export type AssignmentChecks = ReturnType<typeof assignmentChecks>

/** The same exact draft, policy and evidence must pass both the model-facing check and the commit boundary. */
export function assignmentChecks(options: {
  work: WorkstreamRecord
  activity: Activity
  grant: SkyGrant
  now: string
  runId: string
  assess: ActionAssessor
  signal: AbortSignal
  terminal?: AssignmentTerminal
  actions?: AssignmentActions
  steps?: number
  preview?: AssignmentPreview
  share?: (preview: AssignmentPreview) => Promise<void>
  checkCurrent?: () => Promise<void>
  probe?: OutcomeProbe
  linked?: SharedSource[]
  shared: SharedSource[]
  search: WorkstreamStore['sharedSources']
  readShared?: WorkstreamStore['readShared']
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
  const reviewKey = (content: string) => hash(JSON.stringify([content, sources()]))
  return {
    terminal,
    steps: options.steps,
    actions: options.actions,
    preview: options.preview,
    share: options.share,
    checkCurrent: options.checkCurrent,
    canReview: (content: string) => cache.size < (options.steps ?? 4) || cache.has(reviewKey(content)),
    criteria: policy.successCriteria,
    artifacts: artifacts.map((a) => a.id),
    references: linked.map(({ id, title }) => ({ id, title })),
    read(id: string) {
      const hit = artifacts.find((a) => a.id === id) ?? sources().find((s) => s.id === id)
      if (hit || !terminal?.autonomous || !/^terminal-\d+$/.test(id)) return hit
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
    async verify(content: string) {
      signal.throwIfAborted()
      const journal = await terminal?.recover()
      await options.actions?.recover()
      const evidence = sources()
      const key = reviewKey(content)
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
      let assessment
      try {
        assessment = await assess(
          {
            now,
            activity: { title: activity.title, outcome: activity.outcome, notes: activity.notes },
            successCriteria: policy.successCriteria,
            requiredSourceIds,
            artifact: { title: work.title, content },
            sources: evidence,
            ...assignmentContext(work),
          },
          signal,
        )
      } catch {
        signal.throwIfAborted()
        throw new WorkstreamError(
          'The independent draft check failed. Check the Reasoning model in the agent’s settings and retry.',
        )
      }
      const checked = verifyActionArtifact({
        activity,
        policy: { ...policy, requiredSourceIds },
        assessment,
        content,
        sources: evidence,
        runId,
        now,
        policyRevision: grant.revision,
      })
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
      if (preferred === 'health' && !repairing && journal?.missions.some((entry) => entry.result?.changes.length)) {
        checked.outcome = 'needs_review'
        checked.reasons.push(
          'The terminal reported changes during a read-only investigation. Review the changes with the owner.',
        )
      }
      if (observation && !observation.verified) {
        checked.outcome = 'needs_review'
        checked.reasons.push(observation.evidence)
      }
      if (latest && !last) {
        checked.outcome = 'needs_review'
        checked.reasons.push('An interrupted mission has no result. Check for partial changes before continuing.')
      }
      // A real rehearsal can settle a partial investigation. A refusal or failed run still stops completion.
      if (last && last.outcome !== 'completed' && !(last.outcome === 'partial' && observation?.verified)) {
        checked.outcome = 'needs_review'
        checked.reasons.push('Terminal work is ' + last.outcome + '. ' + last.outstanding.join(' '))
      }
      cache.set(key, checked)
      return checked
    },
  }
}
