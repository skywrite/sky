import { join } from 'node:path'
import { z } from 'zod'
import { requestBroker } from '#lib/agents/broker/client.ts'
import { action, type Action, type Result } from '#lib/agents/broker/protocol.ts'
import { purchaseRequest, type BuyItemInput } from '#lib/agents/terminal/mod.ts'
import { assignmentPolicy } from '#lib/agents/types.ts'
import { atomicWrite, hash, readOptional } from '#lib/outbox/files.ts'
import type { WorkstreamStore } from './store.ts'
import { WorkstreamError, type WorkstreamRecord } from './types.ts'

const record = z.strictObject({
  key: z.string(),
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
  if ('target' in input) return input.target
  if (input.op === 'submit') return new URL(input.destination).origin
  if ('path' in input) return input.path
  if ('folder' in input) return input.folder
  return input.op
}

// The project run lock serializes the journal. Never persist message bodies, credentials, form fields or
// browser responses. A lost reply must leave a reservation, even across Retry, feedback and restarts.
export function assignmentActions(
  store: Pick<WorkstreamStore, 'stateDir'>,
  work: WorkstreamRecord,
  call = requestBroker,
) {
  const file = join(store.stateDir, work.id + '.actions.json')
  const brief = work.assignment!.requestHash
  const automatic = (work.assignment!.workPolicy ?? assignmentPolicy(work.assignment!.profile)).automaticCheckout
  let entries: Entry[] = []
  let loaded = false
  const save = () => atomicWrite(file, JSON.stringify({ brief, entries }), { sync: true })
  const receipts = () => entries.map(({ key: _key, ...entry }, index) => ({ id: 'action-' + (index + 1), ...entry }))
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
      if (!entry) return { ok: false, message: 'Use a reference from this assignment’s action history.' }
      const result = await call(op, signal)
      if (result.ok && result.reference === reference && result.state) {
        if (entry.state !== result.state) {
          entry.state = result.state === 'denied' ? 'declined' : result.state
          await save()
        }
      }
      return result
    }
    if (
      [
        'accounts',
        'read',
        'openDraft',
        'browse',
        'folders',
        'folder.list',
        'folder.read',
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
    const key = hash(JSON.stringify([work.id, brief, identity]))
    const prior = entries.find((item) => item.key === key)
    if (prior && !['not_started', 'denied'].includes(prior.state))
      return {
        ok: false,
        reference: prior.reference,
        state: prior.state,
        message: 'Already requested. No repeat action taken. Check the saved reference or Activity.',
      }
    const entry: Entry = {
      key,
      op: op.op,
      target: target(op),
      state: 'unconfirmed',
      requiresExecution: execution && op.op !== 'draft',
    }
    if (prior) entries[entries.indexOf(prior)] = entry
    else entries.push(entry)
    await save()
    signal.throwIfAborted()
    const result = await call('listing' in op ? { ...op, requestId: 'work-' + key } : op, signal)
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
  return {
    automatic,
    pending,
    // The existing Projects scan can wait on a broker receipt without spending model steps or daily attempts.
    async stillWaiting(reference: string, signal: AbortSignal) {
      await recover()
      const entry = pending(reference)
      if (!entry) return false
      const state = entry.state
      try {
        const result = await request(
          entry.op.startsWith('purchasing.')
            ? { op: 'purchasing.status', orderRef: reference }
            : { op: 'review.status', reference },
          signal,
        )
        return result.state === state || result.state === 'not_started'
      } catch (error) {
        // This is a read-only check. A slow host can be checked again on the next scan.
        if (signal.aborted) return true
        throw error
      }
    },
    recover,
    request,
    purchase: (input: BuyItemInput, signal: AbortSignal) =>
      request(purchaseRequest(input, 'work', automatic), signal, input.action === 'buy'),
    outstanding: () =>
      entries.filter(
        (entry) =>
          entry.requiresExecution &&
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
