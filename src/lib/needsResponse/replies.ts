import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { z } from 'zod'
import { requireSlackMentions } from '#commands/all/slack/lib/mentions.ts'
import { readJson, writeJson, withProcessLock } from '#lib/jobs/files.ts'
import { emailDraftParts } from '#lib/messaging/email.ts'
import { SendError } from '#lib/messaging/permissions.ts'
import type { MessageHost, Review } from '#lib/messaging/send.ts'
import { hash } from '#lib/outbox/files.ts'
import { DraftMutationSchema, mutateWritingDraft } from '#lib/writingVoice/draftActions.ts'
import { formatRewriteInstruction } from '#lib/writingVoice/draftRewrite.ts'
import type { WritingDraftStore } from '#lib/writingVoice/drafts.ts'
import {
  currentDraftVersion,
  unquotedDraft,
  type WritingDraft,
  type WritingDraftView,
} from '#lib/writingVoice/draftTypes.ts'
import { WritingVoiceError } from '#lib/writingVoice/types.ts'
import type { Instant } from '#universal/dates/nbdt/mod.ts'
import type { ReplyReceipt, ReplyRecord, ReplyActivity } from './activity.ts'
import { canDelegate, delegationRules, exactRecipient, routineText, type RuleChange } from './delegation.ts'
import { replyChatId, type ReplySource } from './replyChat.ts'
import { prepareReply } from './replyDelivery.ts'
import { hasReplyPlaceholder } from './replyPlaceholder.ts'
import { ghostwrite, planReply, replyInput, verifyRoutine, type ReplyPlan, type ReplyResearch } from './replyPlan.ts'
import type { ReplyContext, StoredNeedsResponseEntry as Entry } from './types.ts'

export interface ReplyQueue {
  now: () => Instant
  activity: () => Promise<ReplyRecord[]>
  pending: () => Promise<Entry[]>
  refresh: () => Promise<unknown>
  delivered: (item: Entry, receipt: ReplyReceipt) => Promise<void>
}
export interface ReplyOptions extends MessageHost {
  store: WritingDraftStore
  directory: string
  rulesDirectory?: string
  research?: ReplyResearch
  plan?: typeof planReply
  findChat?: (prefix: string) => string | undefined
  /** What the writer is asked for */
  input?: typeof replyInput
  write?: typeof ghostwrite
  prepare?: typeof prepareReply
  verify?: typeof verifyRoutine
  fresh: (item: Entry, signal?: AbortSignal) => Promise<boolean>
}
const draftRef = { draftId: z.string().min(1), revision: z.number().int().positive() }
export const ReplyCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('open') }),
  z.strictObject({
    action: z.literal('compose'),
    /** The answer the owner picked. The reply says this instead of what Sky would propose. */
    answer: z.string().trim().min(1).max(400).optional(),
  }),
  z.strictObject({ action: z.literal('write'), text: z.string().trim().min(1).max(40000) }),
  z.strictObject({
    action: z.literal('change'),
    ...draftRef,
    change: z.union([DraftMutationSchema, z.strictObject({ action: z.literal('adopt') })]),
  }),
  z.strictObject({
    action: z.literal('rewrite'),
    ...draftRef,
    instruction: z.string().trim().min(1).max(4000),
    selection: z.string().trim().min(1).max(4000).optional(),
  }),
  z.strictObject({ action: z.literal('review'), ...draftRef }),
  z.strictObject({
    action: z.literal('mention'),
    approvalId: z.uuid(),
    index: z.number().int().nonnegative(),
    personId: z.string().max(64),
  }),
  z.strictObject({ action: z.literal('send'), approvalId: z.uuid() }),
])
export type ReplyCommand = z.infer<typeof ReplyCommand>
type Prepared = Awaited<ReturnType<typeof prepareReply>>
interface Snapshot {
  /** Older provisional drafts and unattended attempts have no owner-reviewed context. */
  planning?: 'review' | 'automatic'
  plan?: ReplyPlan
  /** The picked answer the draft gives */
  answer?: string
  provisional?: WritingDraft
  savedId?: string
  problem?: string
}
export interface ReplyView {
  context: ReplyContext
  plan?: ReplyPlan
  draft?: WritingDraftView
  chatId?: string
  problem?: string
  approval?: { review: Review; approvalId: string }
  sent?: boolean
}
export type ReplyService = ReturnType<typeof createReplyService>
const stale = () =>
  new WritingVoiceError(
    'This request changed or was already answered. Nothing was sent. Close the reply and review the current conversation.',
    409,
  )
const changed = () =>
  new WritingVoiceError(
    'This draft changed. Your edits are preserved. Reopen the reply to see its latest version.',
    409,
  )
// The same row can acquire a different source message after regrouping a conversation.
const keyFor = (entry: Entry) => hash(JSON.stringify([entry.id, entry.version, entry.context?.messageId, entry.target]))
const evidenceKey = (entry: Entry) => hash(JSON.stringify([entry.target, entry.context]))

// A new choice can replace a preview without changing its ID or revision. Bind the link to the
// exact source and wording. Only opaque keys go in URLs, never an account, sender or message ID.
function chatPrefix(item: Entry, state: Snapshot, draft: WritingDraftView) {
  const { text, author, direction } = currentDraftVersion(draft)
  const version = hash(
    JSON.stringify([
      evidenceKey(item),
      item.senderName,
      item.source,
      item.contextLabel,
      text,
      author,
      direction,
      draft.revision,
      state.plan,
      state.answer,
    ]),
  )
  return 'nr-' + keyFor(item).slice(0, 24) + '-' + version.slice(0, 24) + '-'
}

function originalRequest(context: string): string | undefined {
  try {
    const { messages } = JSON.parse(context) as Pick<ReplyContext, 'messages'>
    const body = messages.find((m) => m.requested)?.body
    return typeof body === 'string' ? body : undefined
  } catch {
    // A long conversation may have reached the writer's context limit.
    return undefined
  }
}

export function createReplyService(queue: ReplyQueue, options: ReplyOptions) {
  const {
    directory,
    store,
    plan = planReply,
    input: inputFor = replyInput,
    write = ghostwrite,
    prepare = prepareReply,
    verify = verifyRoutine,
  } = options
  const rules = delegationRules(options.rulesDirectory ?? directory, queue.now)
  const approvals = new Map<
    string,
    { approvalId: string; prepared: Prepared; revision: number; draftId: string; evidence: string }
  >()
  const fileFor = (key: string) => path.join(directory, 'drafts', key + '.json')
  const current = async (id: string, version: string) => {
    const entry = (await queue.pending()).find((e) => e.id === id && e.version === version)
    if (!entry) throw stale()
    return entry
  }
  const readDraft = async (state: Snapshot, source: string): Promise<WritingDraftView | undefined> => {
    const record = state.savedId ? await store.require(state.savedId) : state.provisional
    if (!record) return
    if (record.source !== source) throw changed()
    return { ...record, turn: 1, unsaved: !state.savedId }
  }
  const chatSource = async (threadId: string): Promise<ReplySource | undefined> => {
    const match = replyChatId.exec(threadId)
    if (!match) return
    const item = (await queue.pending()).find((entry) => keyFor(entry).startsWith(match[1]!))
    if (!item?.context) return
    const key = keyFor(item)
    const state = await readJson<Snapshot>(fileFor(key))
    const draft = state && (await readDraft(state, 'needs-response:' + key))
    if (!state || !draft || !threadId.startsWith(chatPrefix(item, state, draft))) return
    const { prior, messages } = item.context
    const { version, text, author, direction } = currentDraftVersion(draft)
    const { plan } = state
    return {
      sender: item.senderName,
      source: item.source,
      topic: item.contextLabel,
      conversation: { prior, messages },
      recommendation: plan && { take: plan.take, reason: plan.reason, meaning: plan.meaning },
      picked: state.answer,
      draft: { version, text, author, direction },
    }
  }
  const perform = async (
    item: Entry,
    command: ReplyCommand,
    signal?: AbortSignal,
    automatic = false,
  ): Promise<ReplyView> => {
    const { id, version, context } = item
    if (!context)
      throw new WritingVoiceError(
        'The original message isn’t available yet. Refresh Today or open the source conversation.',
        409,
      )
    const key = keyFor(item)
    const file = fileFor(key)
    const source = 'needs-response:' + key
    const existing = await readJson<Snapshot>(file)
    // Re-plan untouched previews on the owner's first visit. Never replace an adopted version
    // or a delivery record, even if it predates the reviewed reply workflow.
    const refreshPreview =
      !automatic &&
      !existing?.savedId &&
      existing?.planning !== 'review' &&
      (command.action === 'open' || command.action === 'compose' || command.action === 'write')
    const state: Snapshot = refreshPreview ? { planning: 'review', problem: existing?.problem } : (existing ?? {})
    const save = () => writeJson(file, state, 2)
    const read = () => readDraft(state, source)
    const show = async (): Promise<ReplyView> => {
      const draft = await read()
      const prefix = draft && chatPrefix(item, state, draft)
      return {
        context,
        plan: state.plan,
        draft,
        // A closed chat keeps its own durable links. Only reuse a live thread for these exact words.
        chatId: prefix && (options.findChat?.(prefix) ?? prefix + randomUUID()),
        problem: state.problem,
      }
    }
    const check = async () => {
      const latest = await current(id, version)
      if (evidenceKey(latest) !== evidenceKey(item)) throw stale()
    }
    const link = async (savedId: string) => {
      state.savedId = savedId
      delete state.provisional
      await save()
    }
    const adopt = async () => {
      if (state.savedId) return state.savedId
      if (!state.provisional) throw changed()
      const record = await store.adopt(state.provisional)
      await link(record.id)
      return record.id
    }
    const makeReview = async (draft: WritingDraftView) => {
      if (hasReplyPlaceholder(currentDraftVersion(draft).text))
        throw new WritingVoiceError(
          'This reply still contains a placeholder. Edit the draft before sending. Nothing was sent.',
          409,
        )
      return prepare(
        {
          store,
          permissions: options.permissions,
          secrets: options.secrets,
          find: async (requested) => {
            const latest = await read()
            return latest?.id === requested ? latest : undefined
          },
          link,
        },
        item,
        draft.id,
        draft.revision,
        signal,
      )
    }

    const deliver = async (prepared: Prepared, revision: number, by: ReplyReceipt['by']) => {
      const fresh = await options.fresh(item, signal).catch(() => {
        throw new SendError(
          'Sky could not check the latest message in ' +
            item.source +
            '. Nothing was sent. Check the connection and review the reply again.',
        )
      })
      if (!fresh) throw stale()
      await check()
      const { review } = prepared
      if (review.provider === 'slack') requireSlackMentions(review.mentions)
      if (by === 'sky') {
        const latest = await rules.load()
        if (
          !canDelegate(item, latest, queue.now()) ||
          !latest.categories.some((category) => category === state.plan?.category) ||
          !exactRecipient(item, review)
        )
          throw stale()
      }
      await prepared.send(signal)
      try {
        const draft = await store.require(prepared.draftId())
        const v = draft.versions.find((v) => v.version === revision)
        const waitingFor =
          revision === 1 ? state.plan?.waitingFor : v?.text.includes('?') ? 'Waiting for a reply' : undefined
        await queue.delivered(item, {
          by,
          draftId: draft.id,
          revision,
          reason: by === 'sky' ? state.plan!.reason : 'You reviewed this reply before sending.',
          waitingFor,
        })
      } catch {
        throw new SendError(
          'The reply was sent, but Sky could not record it. Check the original conversation before continuing. Do not resend.',
          true,
        )
      }
      return { context, sent: true }
    }

    const rewrite = async (draft: WritingDraftView, instruction: string, selection?: string) => {
      const savedId = await adopt()
      const { modelInstruction, ownerDirection } = formatRewriteInstruction(instruction, selection)
      const next = await write(
        store,
        { ...draft.input, instruction: modelInstruction },
        signal,
        currentDraftVersion(draft).text,
      )
      if (hasReplyPlaceholder(next.draft))
        throw new WritingVoiceError(
          'Ghostwriter left a placeholder in the revision. Your draft is unchanged. Edit it or try a different instruction.',
          503,
        )
      await check()
      await store.revise(savedId, draft.revision, { ...next, draft: unquotedDraft(next.draft) }, 'sky', ownerDirection)
    }

    if (command.action === 'open') {
      // Once the owner opens a request, leave it in their hands even if drafting is interrupted.
      if (!existing) await save()
      return show()
    }
    if (command.action === 'compose' || command.action === 'write') {
      const answer = command.action === 'compose' ? command.answer : undefined
      const picked = answer !== undefined && answer !== state.answer
      if (!picked && (state.savedId || state.provisional || (automatic && existing))) {
        if (command.action === 'write') throw changed()
        return show()
      }
      if (picked && state.savedId) {
        // The owner's own draft is kept as its earlier version. A preview nobody used is simply replaced.
        approvals.delete(key)
        await rewrite((await read())!, `Change the reply so that it gives this answer: ${answer}`)
        delete state.plan
        state.answer = answer
        await save()
        return show()
      }
      if (!existing) await save()
      if (command.action === 'write') {
        delete state.plan
        const record = store.initial(inputFor(item, command.text), command.text, source, key)
        record.versions[0].author = 'you'
        record.versions[0].accepted = true
        state.provisional = record
        await adopt()
      } else {
        const mode = automatic ? 'automatic' : 'review'
        const proposal = answer
          ? undefined
          : (state.plan ?? (await plan(item, signal, mode, automatic ? undefined : options.research)))
        state.planning = mode
        state.plan = proposal
        state.answer = answer
        const input = inputFor(item, answer ?? proposal!.meaning)
        signal?.throwIfAborted()
        let written = await write(store, input, signal)
        if (!automatic && hasReplyPlaceholder(written.draft)) {
          signal?.throwIfAborted()
          written = await write(
            store,
            {
              ...input,
              instruction:
                input.instruction +
                ' The first attempt included a placeholder. Give a finished reply using only the proposed answer. Omit any unresolved detail.',
            },
            signal,
          )
        }
        signal?.throwIfAborted()
        if (hasReplyPlaceholder(written.draft))
          throw new WritingVoiceError(
            'Ghostwriter left a placeholder in the reply. Nothing was sent. Reload to try again or write your own reply.',
            503,
          )
        await check()
        approvals.delete(key)
        // This provisional key is shared by tabs until first use allocates a readable notebook ID.
        state.provisional = store.initial(input, unquotedDraft(written.draft), source, key)
        state.provisional.versions[0].agentModel = written.agentModel
        await save()
        if (automatic && proposal) {
          const { category } = proposal
          const saved = await rules.load()
          if (category === 'review' || !saved.categories.includes(category) || !canDelegate(item, saved, queue.now()))
            return show()
          const draft = (await read())!
          const text = currentDraftVersion(draft).text
          if (!routineText(text) || text.length > 600 || !(await verify(item, category, text))) return show()
          try {
            const prepared = await makeReview(draft)
            if (prepared.review.text !== text || !exactRecipient(item, prepared.review)) return show()
            return await deliver(prepared, draft.revision, 'sky')
          } catch (error) {
            state.problem =
              error instanceof SendError
                ? error.message
                : error instanceof WritingVoiceError
                  ? error.message
                  : 'Sky could not confirm delivery. Check the original conversation before sending.'
            await save()
          }
        }
      }
      return show()
    }
    if (command.action === 'send' || command.action === 'mention') {
      const pending = approvals.get(key)
      if (!pending || pending.approvalId !== command.approvalId)
        throw new WritingVoiceError('This review expired or was already used. Review the reply again.', 409)
      const { prepared, revision } = pending
      const latest = await read()
      if (pending.evidence !== evidenceKey(item) || latest?.id !== pending.draftId || latest.revision !== revision) {
        approvals.delete(key)
        throw stale()
      }
      const { review } = prepared
      if (command.action === 'mention') {
        const mention = review.provider === 'slack' && review.mentions?.[command.index]
        if (!mention) throw new SendError('Reopen the review to check this Slack mention.')
        const selected =
          command.personId === 'text' ? 'text' : mention.candidates.find((c) => c.id === command.personId)
        if (!selected) throw new SendError('Choose a listed person for this mention.')
        mention.selected = selected
        pending.approvalId = randomUUID()
        return { context, approval: { review, approvalId: pending.approvalId } }
      }
      approvals.delete(key)
      return deliver(prepared, revision, 'reviewed')
    }
    const draft = await read()
    if (!draft || command.draftId !== draft.id || command.revision !== draft.revision) throw changed()
    approvals.delete(key)
    if (command.action === 'review') {
      const prepared = await makeReview(draft)
      const pending = {
        approvalId: randomUUID(),
        prepared,
        revision: draft.revision,
        draftId: draft.id,
        evidence: evidenceKey(item),
      }
      approvals.set(key, pending)
      setTimeout(() => {
        if (approvals.get(key) === pending) approvals.delete(key)
      }, 10 * 60000).unref()
      return { context, approval: { review: prepared.review, approvalId: pending.approvalId } }
    }
    if (command.action === 'change') {
      const savedId = await adopt()
      const change = command.change
      if ('revision' in change && change.revision !== draft.revision) throw changed()
      if (change.action !== 'adopt') await mutateWritingDraft(store, savedId, change)
    } else await rewrite(draft, command.instruction, command.selection)
    return show()
  }
  const run = async (id: string, version: string, command: ReplyCommand, signal?: AbortSignal, automatic = false) => {
    if (command.action === 'open' && !(await current(id, version)).context) await queue.refresh()
    const lockKey = hash(JSON.stringify([id, version]))
    return withProcessLock(fileFor(lockKey) + '.lock', async () => {
      signal?.throwIfAborted()
      const entry = await current(id, version)
      return perform(entry, command, signal, automatic)
    })
  }
  const activity = async (key?: string): Promise<ReplyActivity[]> => {
    const rows = await queue.activity()
    if (!key) return rows.map(({ receipt: _, ...row }) => row)
    const selected = rows.find((r) => r.key === key)
    if (!selected) throw new WritingVoiceError('This request is no longer on Today. Reopen response activity.', 404)
    const { receipt, ...row } = selected
    if (receipt) {
      const draft = await store.get(receipt.draftId)
      const version = draft?.versions.find((v) => v.version === receipt.revision)
      if (draft?.source.startsWith('needs-response:') && version) {
        const delivery = version.deliveries?.[0]
        const reply = delivery?.provider === 'gmail' ? emailDraftParts(version.text).body : version.text
        // The draft already holds the evidence the owner reviewed. Keep it out of the activity index.
        const original = originalRequest(draft.input.context)
        return [
          {
            ...row,
            original,
            reply,
            url: delivery?.url,
            beeperChat: delivery?.provider === 'beeper' ? delivery.target : undefined,
          },
        ]
      }
    }
    return [row]
  }
  return {
    chatSource,
    run: (id: string, version: string, command: ReplyCommand, signal?: AbortSignal) =>
      run(id, version, command, signal),
    activity,
    delegating: async () => {
      const policy = await rules.load()
      return !!(policy.categories.length && policy.contacts.length)
    },
    settings: async (change?: RuleChange) =>
      change ? rules.save(await queue.pending(), change) : rules.get(await queue.pending()),
    afterScan: async () => {
      const policy = await rules.load()
      if (!policy.categories.length || !policy.contacts.length) return
      for (const entry of await queue.pending()) {
        if (!canDelegate(entry, policy, queue.now())) continue
        if (await readJson<Snapshot>(fileFor(keyFor(entry)))) continue
        // Every attempt is recorded before model work. A failed or uncertain send returns to human review.
        await run(entry.id, entry.version, { action: 'compose' }, AbortSignal.timeout(180_000), true).catch(
          () => undefined,
        )
      }
    },
  }
}
