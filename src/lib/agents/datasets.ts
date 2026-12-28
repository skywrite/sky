import { randomUUID } from 'node:crypto'
import type { DatasetAction, DatasetChange } from '#lib/datasets/protocol.ts'
import { DatasetStore, DatasetReview, datasetMessage } from '#lib/datasets/store.ts'
import type { ActivityFacts, Result, Review } from './broker/protocol.ts'
import { localOf, logEvent, now, savePolicy, type Policy } from './broker/state.ts'
import { AgentError } from './host.ts'
import type { Binding } from './software/connection.ts'

// The broker holds the registration lock. Identity and storage locations come from the host.
export async function datasetRequest(
  b: Binding,
  state: Policy,
  request: DatasetAction,
  facts: ActivityFacts,
  approved: Review | undefined,
  starting: () => void,
): Promise<Result> {
  if (state.settings.paused) {
    facts.permission = 'paused'
    throw new AgentError('Broker access is paused.')
  }
  if (!b.datasetRoots) throw new AgentError('Datasets are unavailable on the owner’s Sky.')
  const local = localOf(b)
  const actor = { key: b.key, registration: b.registration }
  const store = new DatasetStore(b.datasetRoots)
  facts.actor = 'agent'
  facts.permission = approved ? 'approved once' : 'dataset grant'
  const event = (status: 'started' | 'complete' | 'review', resultCount?: number) =>
    logEvent(local, 'work', status, 'Dataset · ' + request.op, facts.approval, {
      ...facts,
      resultCount,
      evidence: status === 'complete' ? 'confirmed' : 'observed',
    })
  try {
    const dataset = await store.execute(request, actor, approved?.version, async () => {
      await event('started')
      starting()
    })
    if ('id' in request) facts.target = request.id
    if ('changeId' in dataset) {
      facts.receipt = dataset.changeId
      facts.target = dataset.id
    }
    await event(
      'complete',
      'datasets' in dataset ? dataset.datasets.length : 'rows' in dataset ? dataset.rows.length : 1,
    )
    return { ok: true, dataset, message: 'message' in dataset ? dataset.message : 'Dataset lookup complete.' }
  } catch (e) {
    if (!(e instanceof DatasetReview) || approved) throw new AgentError(datasetMessage(e))
    const proposal: DatasetChange = { op: 'dataset', request: e.request }
    const existing = state.pending.find(
      (p) => p.version === e.version && JSON.stringify(p.request) === JSON.stringify(proposal),
    )
    const id = existing?.id ?? randomUUID()
    if (!existing) {
      if (state.pending.length >= 30)
        throw new AgentError('Too many pending approvals. Resolve requests in Needs You first.')
      state.pending.push({
        id,
        request: proposal,
        at: now(),
        sender: e.name,
        version: e.version,
        datasetBefore: e.before,
        turn: facts.turn,
      })
      facts.permission = 'review'
      facts.target = e.request.id
      await event('review')
      await savePolicy(local, state)
    }
    return { ok: false, reference: id, message: 'Waiting for approval in Needs You. No change was made.' }
  }
}
