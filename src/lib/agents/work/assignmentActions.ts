import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { requestBroker } from '#lib/agents/broker/client.ts'
import { action, type Action, type Result } from '#lib/agents/broker/protocol.ts'
import { diagnostic } from '#lib/agents/diagnostic.ts'
import { workPolicy } from '#lib/agents/managedGuest.ts'
import { purchaseRequest, type BuyItemInput } from '#lib/agents/terminal/mod.ts'
import { atomicWrite, hash, readOptional } from '#lib/jobs/files.ts'
import { WorkstreamError, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import type { AssignmentStore } from './store.ts'

const record = z.strictObject({
  key: z.string(),
  // Old reservation keys include their original salt. Retain it so a lost response
  // cannot become permission to send the same action from the agent turn.
  origin: z.object({ id: z.string(), brief: z.string() }).optional(),
  turn: z.uuid().optional(),
  op: z.string(),
  target: z.string(),
  state: z.string(),
  reference: z.string().optional(),
  requiresExecution: z.boolean(),
})
const journal = z.strictObject({ brief: z.string(), entries: z.array(record) })
type Entry = z.infer<typeof record>

function target(input: Action) {
  if ('listing' in input) {
    const { seller, product, variant, quantity, observedPrice } = input.listing
    return [seller, product, variant, quantity, observedPrice.minor, observedPrice.currency].filter(Boolean).join(' · ')
  }
  if (input.op === 'dataset')
    return input.request.op + ' · ' + ('id' in input.request ? input.request.id : 'new dataset')
  if ('target' in input) return input.target
  if (input.op === 'submit') return new URL(input.destination).origin
  if ('path' in input)
    return [input.folder, input.path, input.op === 'folder.move' ? input.destination : ''].filter(Boolean).join(' · ')
  if ('folder' in input) return input.folder
  return input.op
}

export function assignmentActions(
  store: Pick<AssignmentStore, 'stateDir' | 'agentConfigFile'>,
  work: WorkstreamRecord,
  call = requestBroker,
) {
  return actionJournal(store, work.id, work.assignment!.requestHash, call)
}

// The caller holds the scope's lock. Never persist message bodies, credentials, form fields or
// browser responses. A lost reply must leave a reservation, even across retries, feedback and restarts.
export function actionJournal(
  store: Pick<AssignmentStore, 'stateDir' | 'agentConfigFile'>,
  id: string,
  brief: string,
  call = requestBroker,
) {
  const file = join(store.stateDir, id + '.actions.json')
  const automatic = workPolicy(store.agentConfigFile).automaticCheckout
  let entries: Entry[] = []
  let loaded = false
  const save = () => atomicWrite(file, JSON.stringify({ brief, entries }), { sync: true })
  const receipts = () =>
    entries.map(({ key: _key, turn: _turn, origin: _origin, ...entry }, index) => ({
      id: 'action-' + (index + 1),
      ...entry,
    }))
  async function recover() {
    if (!loaded) {
      const raw = await readOptional(file)
      if (raw !== undefined) {
        const saved = journal.parse(JSON.parse(raw))
        if (saved.brief !== brief)
          throw new WorkstreamError('The assignment changed. Check its action history before continuing.')
        entries = saved.entries
      }
      loaded = true
    }
    return receipts()
  }

  async function request(input: Action, signal: AbortSignal, execution = true): Promise<Result> {
    signal.throwIfAborted()
    await recover()
    const parsed = action.safeParse(input)
    if (!parsed.success) return { ok: false, message: 'Check the operation and its required fields.' }
    const op = parsed.data
    if (op.op === 'review.status' || op.op === 'purchasing.status' || op.op === 'purchasing.receipt') {
      const review = op.op === 'review.status'
      const reference = review ? op.reference : op.orderRef
      const entry = entries.find((item) => item.reference === reference && item.op.startsWith('purchasing.') !== review)
      if (!entry) return { ok: false, message: 'Use a reference from the saved action history.' }
      const result = await call(op, signal)
      if (result.ok && result.reference === reference && result.state) {
        if (entry.state !== result.state) {
          entry.state = result.state === 'denied' ? 'declined' : result.state
          await save()
        }
      }
      return result
    }
    if (op.op === 'dataset' && !('operationId' in op.request)) return call(op, signal)
    if (
      [
        'accounts',
        'read',
        'openDraft',
        'browse',
        'folders',
        'folder.list',
        'folder.read',
        'calendar',
        'calendar.preview',
        'purchasing.capabilities',
      ].includes(op.op)
    )
      return call(op, signal)

    // Canonical parsed fields, never a model-chosen request ID. A review flag cannot turn a pending request
    // into a second direct send. A purchase proposal and a purchase share a reservation for the same item.
    const identity =
      'listing' in op
        ? ['order', op.listing.url, op.listing.variant, op.listing.quantity]
        : { ...op, requireReview: undefined }
    const key = hash(JSON.stringify([id, brief, identity]))
    const matching = entries.filter(
      (item) =>
        item.key === key ||
        (item.origin && item.key === hash(JSON.stringify([item.origin.id, item.origin.brief, identity]))),
    )
    // A released reservation from one source cannot cancel a still-pending effect from another.
    const prior = matching.find((item) => !['not_started', 'denied'].includes(item.state))
    if (prior) {
      // A later instruction to buy an already proposed item requires the merchant result.
      if ('listing' in op && execution && !prior.requiresExecution) {
        prior.requiresExecution = true
        await save()
      }
      return {
        ok: false,
        reference: prior.reference,
        state: prior.state,
        diagnostic: diagnostic('parent.broker', op.op, 'receipt'),
        message: 'Already requested. No repeat action taken. Check the saved reference or Activity.',
      }
    }
    const entry: Entry = {
      key,
      turn: randomUUID(),
      op: op.op,
      target: target(op),
      state: 'unconfirmed',
      requiresExecution: execution && op.op !== 'draft',
    }
    if (matching.length) entries[entries.indexOf(matching[0])] = entry
    else entries.push(entry)
    await save()
    signal.throwIfAborted()
    const result = await call('listing' in op ? { ...op, requestId: 'work-' + key } : op, signal, undefined, entry.turn)
    entry.reference = result.reference
    entry.state = result.state ?? (result.ok ? 'completed' : result.reference ? 'pending' : 'unconfirmed')
    await save()
    return result
  }
  const pending = (reference: string) =>
    entries.find(
      (entry) =>
        entry.reference === reference &&
        ['pending', 'needs_review', 'processing', 'proposed', 'quoted'].includes(entry.state),
    )
  async function checkPending(entry: Entry, signal: AbortSignal) {
    const reference = entry.reference!
    const state = entry.state
    const result = await request(
      entry.op.startsWith('purchasing.')
        ? { op: 'purchasing.status', orderRef: reference }
        : { op: 'review.status', reference },
      signal,
    )
    return result.ok && entry.state !== state
  }
  return {
    automatic,
    async adopt(dir: string, origin: { id: string; brief: string }) {
      const raw = await readOptional(join(dir, origin.id + '.actions.json'))
      if (raw === undefined) return
      const old = journal.parse(JSON.parse(raw))
      if (old.brief !== origin.brief)
        throw new WorkstreamError('The saved action history belongs to a different brief.')
      await recover()
      const keys = new Set(entries.map(({ key }) => key))
      const incoming = old.entries.filter(({ key }) => !keys.has(key))
      if (incoming.length) {
        entries.push(...incoming.map((e) => ({ ...e, origin })))
        await save()
      }
    },
    receipts,
    // Recover a lost response from the host's Activity record. An absent record never releases a reservation.
    async reconcile(signal: AbortSignal) {
      await recover()
      for (const entry of entries) {
        if (entry.state !== 'unconfirmed' || signal.aborted) continue
        try {
          if (!entry.reference && entry.turn) {
            const record = await call({ op: 'review.status', reference: entry.turn, byTurn: true }, signal)
            if (!record.ok || !record.state) continue
            if (entry.op.startsWith('purchasing.') && record.state !== 'not_started' && !record.reference) continue
            entry.reference = record.reference
            entry.state = record.state
            await save()
          }
          if (entry.reference && entry.state === 'unconfirmed') await checkPending(entry, signal)
        } catch {
          // The reservation survives a failed read. Retry the status check on the next pass.
        }
      }
    },
    pending,
    // The assignment worker can wait on a broker receipt without spending model steps or daily attempts.
    async stillWaiting(reference: string, signal: AbortSignal) {
      await recover()
      const entry = pending(reference)
      if (!entry) return false
      const others = entries.filter((e) => e !== entry && e.reference && pending(e.reference))
      for (const candidate of [entry, ...others]) {
        try {
          if (await checkPending(candidate, signal)) return false
        } catch {
          // A failed read cannot imply refusal, delivery or permission to replay.
          if (signal.aborted) break
        }
      }
      return true
    },
    recover,
    request,
    purchase: (input: BuyItemInput, signal: AbortSignal) =>
      request(purchaseRequest(input, 'work', automatic), signal, input.action === 'buy'),
    outstanding: () =>
      entries.filter(
        (entry) =>
          (entry.requiresExecution || entry.state === 'unconfirmed') &&
          !['confirmed', 'completed', 'declined', 'denied', 'cancelled', 'blocked', 'not_started'].includes(
            entry.state,
          ),
      ),
    evidence() {
      if (!entries.length) return []
      const content = receipts()
        .map((entry) => JSON.stringify(entry))
        .join('\n')
      return [{ id: 'action-history', content, version: hash(content) }]
    },
  }
}

export type AssignmentActions = ReturnType<typeof assignmentActions>
