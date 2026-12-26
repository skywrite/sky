import { lstat, readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import {
  AutomationAnswerSchema,
  AutomationCapabilityGapSchema,
  AutomationDestinationSchema,
  AutomationDraftSetupSchema,
  AutomationProposalSchema,
  AutomationProposalVersionSchema,
  AutomationSetupQuestionSchema,
  AutomationSourcesSchema,
  MAX_AUTOMATION_ANSWERS,
  RelatedRoutineSchema,
  type AutomationProposal,
  type AutomationProposalVersion,
} from '#lib/automations/setupTypes.ts'
import { missing, readJson, writeJson } from '#lib/jobs/files.ts'
import { hash, withLock } from '#lib/outbox/files.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import { defaultTrashDir, trashFile } from '../attachments/keep.ts'

export class AutomationDraftError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 503 = 400,
  ) {
    super(message)
  }
}

export const AutomationPendingWorkSchema = z
  .object({
    kind: z.string().trim().min(1).max(60),
    label: z.string().trim().min(1).max(200),
    target: z.string().trim().max(300).optional(),
  })
  .strict()

export const AutomationDraftSchema = z
  .object({
    /** Opaque retry key that also identifies an unfinished draft without leaking titles in URLs. */
    requestId: z.uuid(),
    revise: z.string().trim().min(1).max(120).optional(),
    request: z.string().max(20000),
    answers: z.array(AutomationAnswerSchema).max(MAX_AUTOMATION_ANSWERS).default([]),
    choices: z.array(z.string().max(300)).max(5).optional(),
    answer: z.string().max(10000).default(''),
    sources: AutomationSourcesSchema.default({ include: [], exclude: [], setupOnly: [] }),
    corrections: z.record(z.string(), z.string().max(1000)).optional(),
    edited: z.array(z.string().max(80)).max(40).default([]),
    setup: AutomationDraftSetupSchema.optional(),
    proposal: AutomationProposalSchema.optional(),
    proposals: z.array(AutomationProposalVersionSchema).max(20).default([]),
    gaps: z.array(AutomationCapabilityGapSchema).max(12).default([]),
    related: z.array(RelatedRoutineSchema).max(8).default([]),
    destination: AutomationDestinationSchema.default('automation'),
    destinationReason: z.string().max(400).optional(),
    understanding: z.string().max(600).default(''),
    reply: z.string().max(1200).default(''),
    question: AutomationSetupQuestionSchema.nullable().default(null),
    pendingWork: AutomationPendingWorkSchema.optional(),
    step: z.enum(['intro', 'conversation', 'manual', 'review']).default('intro'),
  })
  .strict()

export type AutomationDraft = z.infer<typeof AutomationDraftSchema>

const SavedDraftSchema = z.object({
  data: AutomationDraftSchema,
  revision: z.number().int().positive(),
  updated: z.string(),
})

const ApprovalReceiptSchema = z.object({
  name: z.string().min(1),
  revision: z.number().int().positive(),
  contentsHash: z.string().min(1),
  revised: z.boolean(),
  approvedAt: z.string(),
})

export type SavedAutomationDraft = z.infer<typeof SavedDraftSchema>
export type ApprovalReceipt = z.infer<typeof ApprovalReceiptSchema>

export type AutomationDraftOpening =
  | SavedAutomationDraft
  | { empty: true }
  | { automationName: string; revision: number; revised: boolean }

export interface AutomationDraftSummary {
  id: string
  revise?: string
  title: string
  trigger?: string
  revision: number
  updated: string
  hasProposal: boolean
  gapCount: number
  pendingWork?: z.infer<typeof AutomationPendingWorkSchema>
}

export interface ApproveDraftResult {
  ok: true
  name: string
  revision: number
  revised: boolean
  idempotent: boolean
}

export interface AutomationDraftStore {
  list: () => Promise<AutomationDraftSummary[]>
  get: (id: string) => Promise<AutomationDraftOpening>
  save: (data: AutomationDraft, revision: number) => Promise<{ revision: number }>
  discard: (id: string, revision: number) => Promise<{ discarded: true }>
  approve: (
    id: string,
    revision: number,
    commit: (draft: AutomationDraft, proposal: AutomationProposal) => Promise<{ name: string; revised: boolean }>,
  ) => Promise<ApproveDraftResult>
}

/** Append a validated proposal snapshot to a draft's durable version list without duplicates. */
export function appendProposalVersion(
  existing: readonly AutomationProposalVersion[],
  proposal: AutomationProposal,
  draftRevision: number,
  savedAt = instantNow(),
): AutomationProposalVersion[] {
  const last = existing.at(-1)
  if (last && last.contents === proposal.contents && last.name === proposal.name) {
    return [...existing]
  }
  const next: AutomationProposalVersion = {
    ...proposal,
    draftRevision,
    savedAt,
  }
  return [...existing, next].slice(-20)
}

function summarizeTitle(data: AutomationDraft): string {
  const candidate =
    data.proposal?.name.replace(/[-_]+/g, ' ').trim() ||
    data.revise?.replace(/[-_]+/g, ' ').trim() ||
    data.request.split(/\r?\n/, 1)[0]?.trim() ||
    'Untitled automation'
  const text = candidate.slice(0, 110)
  return text ? text[0]!.toUpperCase() + text.slice(1) : 'Untitled automation'
}

/**
 * Durable automation draft lifecycle modeled on `workstreams/drafts.ts`.
 * Keeps revisions, proposal history, source selections/exclusions, and explicit edits on disk;
 * rejects stale writes; prevents delayed saves from reviving discards; binds approval to the
 * reviewed revision; and makes retries after a lost response return the same saved routine.
 */
export function createAutomationDraftStore(
  stateDir: string,
  trashDir = defaultTrashDir(stateDir),
): AutomationDraftStore {
  const root = path.join(stateDir, 'automation-drafts')
  const file = (id: string) => path.join(root, z.uuid().parse(id) + '.json')
  const discardReceipt = (id: string) => file(id) + '.discarded'
  const approvalReceipt = (id: string) => file(id) + '.approved.json'
  const locked = <T>(id: string, run: () => Promise<T>) =>
    withLock(path.join(stateDir, `automation-draft-${hash('draft:' + id)}.lock`), run)

  const readDraft = async (id: string): Promise<SavedAutomationDraft | undefined> => {
    try {
      if (!(await lstat(file(id))).isFile()) return undefined
      const raw = await readJson(file(id))
      if (raw === null) return undefined
      const row = SavedDraftSchema.parse(raw)
      if (row.data.requestId === id) return row
    } catch (err) {
      if (!missing(err)) throw err
    }
    return undefined
  }

  const readApproval = async (id: string): Promise<ApprovalReceipt | undefined> => {
    try {
      const raw = await readJson(approvalReceipt(id))
      if (raw === null) return undefined
      return ApprovalReceiptSchema.parse(raw)
    } catch (err) {
      if (!missing(err)) throw err
    }
    return undefined
  }

  const isDiscarded = async (id: string): Promise<boolean> => {
    if (!z.uuid().safeParse(id).success) return false
    const receipt = await readJson(discardReceipt(id))
    return receipt !== null && !(await readDraft(id))
  }

  return {
    list: async () => {
      const files = await readdir(root).catch((err) => {
        if (!missing(err)) throw err
        return [] as string[]
      })
      const rows: AutomationDraftSummary[] = []
      for (const name of files) {
        if (!name.endsWith('.json') || name.endsWith('.approved.json')) continue
        const id = name.slice(0, -5)
        if (!z.uuid().safeParse(id).success) continue
        if (await readApproval(id)) continue
        const row = await readDraft(id)
        if (!row) continue
        rows.push({
          id,
          revise: row.data.revise,
          title: summarizeTitle(row.data),
          trigger: row.data.proposal?.trigger,
          revision: row.revision,
          updated: row.updated,
          hasProposal: Boolean(row.data.proposal),
          gapCount: row.data.gaps.length,
          pendingWork: row.data.pendingWork,
        })
      }
      return rows.sort((a, b) => b.updated.localeCompare(a.updated))
    },

    get: async (id) => {
      if (!z.uuid().safeParse(id).success) {
        throw new AutomationDraftError('This draft link is invalid. Open Automations and choose a draft.', 400)
      }
      const approved = await readApproval(id)
      if (approved) {
        return { automationName: approved.name, revision: approved.revision, revised: approved.revised }
      }
      const entry = await readDraft(id)
      if (!entry && (await readJson(discardReceipt(id))) !== null) {
        throw new AutomationDraftError('This draft was discarded. Open Automations to start a new draft.', 404)
      }
      return entry ?? { empty: true }
    },

    save: async (rawData, revision) => {
      const data = AutomationDraftSchema.parse(rawData)
      if (!Number.isInteger(revision) || revision < 0) {
        throw new AutomationDraftError('Draft revision must be a non-negative integer.', 400)
      }
      const id = data.requestId
      return locked(id, async () => {
        if (await readApproval(id)) {
          throw new AutomationDraftError('This draft was already approved. Open the automation to edit it.', 409)
        }
        if (await isDiscarded(id)) {
          throw new AutomationDraftError('This draft was discarded. Open Automations to start a new draft.', 409)
        }
        const current = await readDraft(id)
        if ((current?.revision ?? 0) !== revision) {
          if (current && JSON.stringify(current.data) === JSON.stringify(data)) {
            return { revision: current.revision }
          }
          throw new AutomationDraftError(
            'This draft changed in another tab. Reopen the latest version so you do not overwrite newer edits.',
            409,
          )
        }
        const nextRevision = revision + 1
        const now = instantNow()
        const priorProposals = (
          data.proposals.length >= (current?.data.proposals.length ?? 0)
            ? data.proposals
            : (current?.data.proposals ?? [])
        ).map((entry) => (entry.savedAt ? entry : { ...entry, draftRevision: nextRevision, savedAt: now }))
        const nextData: AutomationDraft = data.proposal
          ? {
              ...data,
              proposals: appendProposalVersion(priorProposals, data.proposal, nextRevision, now),
            }
          : { ...data, proposals: priorProposals }
        await writeJson(file(id), { data: nextData, revision: nextRevision, updated: now })
        return { revision: nextRevision }
      })
    },

    discard: async (id, revision) => {
      if (!z.uuid().safeParse(id).success) {
        throw new AutomationDraftError('This draft link is invalid.', 400)
      }
      if (!Number.isInteger(revision) || revision < 0) {
        throw new AutomationDraftError('Draft revision must be a non-negative integer.', 400)
      }
      return locked(id, async () => {
        if (await readApproval(id)) {
          throw new AutomationDraftError('This automation was already approved. Manage it from Automations.', 409)
        }
        const current = await readDraft(id)
        if (!current) {
          const previous = await readJson(discardReceipt(id))
          if (previous === revision) return { discarded: true }
          if (revision === 0 && previous === null) {
            await writeJson(discardReceipt(id), revision)
            return { discarded: true }
          }
          throw new AutomationDraftError('This draft is unavailable. Reopen Automations to refresh.', 404)
        }
        if (current.revision !== revision) {
          throw new AutomationDraftError(
            'This draft changed in another tab. Reopen it to review the latest version before discarding.',
            409,
          )
        }
        try {
          await writeJson(discardReceipt(id), revision)
          await trashFile(file(id), trashDir)
        } catch {
          throw new AutomationDraftError(
            'Sky couldn’t move this draft to Trash. Check file permissions and try again.',
            503,
          )
        }
        return { discarded: true }
      })
    },

    approve: async (id, revision, commit) => {
      if (!z.uuid().safeParse(id).success) {
        throw new AutomationDraftError('This draft link is invalid.', 400)
      }
      if (!Number.isInteger(revision) || revision < 1) {
        throw new AutomationDraftError('Approval requires a saved draft revision.', 400)
      }
      return locked(id, async () => {
        const existingApproval = await readApproval(id)
        if (existingApproval) {
          if (existingApproval.revision === revision) {
            return {
              ok: true,
              name: existingApproval.name,
              revision: existingApproval.revision,
              revised: existingApproval.revised,
              idempotent: true,
            }
          }
          throw new AutomationDraftError(
            `This draft was already approved at revision ${existingApproval.revision}. Stale revision ${revision} cannot overwrite it.`,
            409,
          )
        }
        if (await isDiscarded(id)) {
          throw new AutomationDraftError('This draft was discarded and cannot be approved.', 409)
        }
        const current = await readDraft(id)
        if (!current) {
          throw new AutomationDraftError('This draft was not found. Save or reopen it before approving.', 404)
        }
        if (current.revision !== revision) {
          throw new AutomationDraftError(
            `Draft revision ${revision} is out of date (current revision is ${current.revision}). Review the latest proposal before approving.`,
            409,
          )
        }
        const proposal = current.data.proposal
        if (!proposal) {
          throw new AutomationDraftError(
            'This draft does not have a validated proposal to approve yet. Resolve open gaps or preview your settings first.',
            400,
          )
        }
        const committed = await commit(current.data, proposal)
        const receipt: ApprovalReceipt = {
          name: committed.name,
          revision: current.revision,
          contentsHash: hash(proposal.contents),
          revised: committed.revised,
          approvedAt: instantNow(),
        }
        await writeJson(approvalReceipt(id), receipt)
        return {
          ok: true,
          name: committed.name,
          revision: current.revision,
          revised: committed.revised,
          idempotent: false,
        }
      })
    },
  }
}
