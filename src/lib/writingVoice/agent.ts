import * as path from 'node:path'
import { atomicWrite, readOptional, withLock } from '#lib/jobs/files.ts'
import { apiErrorMessage } from '#shared/models/Chat/ChatEngine/turnErrorMessage.ts'
import { assembleOrganizedRules } from './changeSummary.ts'
import { createVoiceIntelligence, type VoiceIntelligence } from './intelligence.ts'
import { DEFAULT_VOICE_RULES, WritingVoiceStore } from './store.ts'
import {
  CompactionSchema,
  DraftInputSchema,
  MAX_WRITING_CHARS,
  OrganizeRulesSchema,
  SeedRulesSchema,
  WritingVoiceError,
  type VoiceCompactPreview,
  type VoiceDraft,
  type VoiceDraftInput,
  type VoiceEditRecord,
  type VoiceOrganizePreview,
  type VoiceSeedRules,
} from './types.ts'

export const AUTO_COMPACT_LESSONS = 8
const maintenance = new Map<string, Promise<void>>()

/** What the writer needs from the drafts: the owner's edits and their lessons, and a way to mark them folded in. */
export interface VoiceLessons {
  edits(source?: string): Promise<VoiceEditRecord[]>
  fold(ids: string[]): Promise<void>
}

export class WritingVoice {
  /** Set by the draft store. Drafts are the only thing Sky learns from, so a writer without them knows only the rules. */
  lessons?: VoiceLessons

  constructor(
    readonly store: WritingVoiceStore,
    readonly intelligence: VoiceIntelligence = createVoiceIntelligence(),
    private readonly recipientPriorities?: (recipient: string, signal?: AbortSignal) => Promise<string | null>,
  ) {}

  /** Lessons the rules already hold, from a fold-in that did not finish marking its drafts, are not read twice. */
  private async learned(): Promise<VoiceEditRecord[]> {
    const folding = new Set((await this.store.rules()).folding)
    return ((await this.lessons?.edits()) ?? []).filter((edit) => edit.answer && edit.lesson && !folding.has(edit.id))
  }

  async draft(input: VoiceDraftInput, signal?: AbortSignal): Promise<VoiceDraft> {
    signal?.throwIfAborted()
    // The writer never needs delivery identifiers or attached file metadata in the message.
    const {
      slackReplyTo: _replyTo,
      gmailReplyTo: _gmail,
      attachments: _attachments,
      ...value
    } = DraftInputSchema.parse(input)
    await this.store.initialize()
    const [rules, learned, priorities] = await Promise.all([
      this.store.rules(),
      this.learned(),
      value.recipient && this.recipientPriorities?.(value.recipient, signal).catch(() => null),
    ])
    signal?.throwIfAborted()
    const relevant = learned.toSorted((a, b) => Number(b.medium === value.medium) - Number(a.medium === value.medium))
    const written = await this.intelligence.draft(
      {
        ...value,
        ...(priorities ? { recipientPriorities: priorities } : {}),
        rules: rules.text,
        lessons: learned.map((edit) => edit.lesson!),
        examples: relevant.slice(0, 4).map((edit) => ({
          ...edit,
          original: edit.original.slice(0, 2000),
          revised: edit.revised.slice(0, 2000),
        })),
      },
      signal,
    )
    signal?.throwIfAborted()
    if (!written.draft.trim() || written.draft.length > MAX_WRITING_CHARS)
      throw new WritingVoiceError('The writing agent returned an invalid draft.')
    this.scheduleCompaction()
    return { ...written, rulesRevision: rules.revision }
  }

  /** Preview what folding the next batch of confirmed lessons will add, without changing rules or drafts. */
  async previewCompact(): Promise<VoiceCompactPreview> {
    const lessons = this.lessons
    const rules = await this.store.rules()
    if (!lessons) return { lessons: [], covered: [], rulesRevision: rules.revision, editRevisions: {} }
    await this.finishFolding(lessons)
    const edits = await this.learned()
    if (!edits.length) return { lessons: [], covered: [], rulesRevision: rules.revision, editRevisions: {} }
    const batch = edits.slice(-12)
    const plan = CompactionSchema.parse(await this.intelligence.compact(rules.text, batch))
    return {
      ...plan,
      rulesRevision: rules.revision,
      editRevisions: Object.fromEntries(batch.map((edit) => [edit.id, edit.revision])),
    }
  }

  /** Fold lessons into the rules. When `reviewed` is supplied, applies that exact previewed plan atomically. */
  async compact(force = true, reviewed?: VoiceCompactPreview): Promise<{ compacted: number }> {
    const lessons = this.lessons
    if (!lessons) return { compacted: 0 }
    return withLock(path.join(this.store.stateDir, 'compact.lock'), async () => {
      await this.finishFolding(lessons)
      const edits = await this.learned()
      if (!edits.length || (!force && !reviewed && edits.length < AUTO_COMPACT_LESSONS)) return { compacted: 0 }
      const rules = await this.store.rules()
      let batch: VoiceEditRecord[]
      let plan
      if (reviewed) {
        if (reviewed.rulesRevision !== rules.revision)
          throw new WritingVoiceError('Your style guide changed since this preview. Refresh the preview first.', 409)
        const byId = new Map(edits.map((edit) => [edit.id, edit]))
        const entries = Object.entries(reviewed.editRevisions)
        if (!entries.length) return { compacted: 0 }
        batch = []
        for (const [id, revision] of entries) {
          const current = byId.get(id)
          if (!current || current.revision !== revision)
            throw new WritingVoiceError('A learned item changed since this preview. Refresh the preview first.', 409)
          batch.push(current)
        }
        plan = CompactionSchema.parse({ lessons: reviewed.lessons, covered: reviewed.covered })
      } else {
        batch = edits.slice(-12)
        plan = await this.intelligence.compact(rules.text, batch)
        // An answer the owner changed while the model worked must not be folded in as it was.
        const current = new Map((await this.learned()).map((edit) => [edit.id, edit.revision]))
        if (batch.some((edit) => current.get(edit.id) !== edit.revision))
          throw new WritingVoiceError('An edit changed during compaction. Try again.', 409)
      }
      await this.store.fold(rules, batch, plan)
      await this.finishFolding(lessons)
      await atomicWrite(path.join(this.store.stateDir, 'compaction.json'), JSON.stringify({ error: null }))
      return { compacted: batch.length }
    })
  }

  /** Extract starter style rules from pasted or imported message samples without saving them. */
  async seed(samples: readonly { medium: string; text: string }[]): Promise<VoiceSeedRules> {
    const cleaned = samples
      .map((sample) => ({ medium: sample.medium.trim().slice(0, 80) || 'Message', text: sample.text.trim() }))
      .filter((sample) => sample.text.length >= 10)
      .slice(0, 10)
    if (!cleaned.length) throw new WritingVoiceError('Provide at least one writing sample to analyze.')
    const total = cleaned.reduce((sum, item) => sum + item.text.length, 0)
    if (total > MAX_WRITING_CHARS)
      throw new WritingVoiceError(`Keep writing samples under ${MAX_WRITING_CHARS.toLocaleString('en-US')} characters.`)
    if (!this.intelligence.seed)
      throw new WritingVoiceError('Rule extraction from writing samples is unavailable right now.', 503)
    const rules = await this.store.rules()
    return SeedRulesSchema.parse(await this.intelligence.seed(rules.text, cleaned))
  }

  /** Propose a cleaned-up, heading-grouped version of the Style Guide without saving anything. */
  async organize(): Promise<VoiceOrganizePreview> {
    if (!this.intelligence.organize)
      throw new WritingVoiceError('Organizing writing rules is unavailable right now.', 503)
    const rules = await this.store.rules()
    if (rules.text.trim().length < 40)
      throw new WritingVoiceError('Add a few writing rules before organizing your Style Guide.')
    const plan = OrganizeRulesSchema.parse(await this.intelligence.organize(rules.text))
    const proposedText = assembleOrganizedRules(plan)
    return {
      ...plan,
      rulesRevision: rules.revision,
      proposedText,
    }
  }

  /** The rules write records what it took. Marking the drafts, then dropping that record, can always be finished later. */
  private async finishFolding(lessons: VoiceLessons): Promise<void> {
    const { folding } = await this.store.rules()
    if (!folding.length) return
    await lessons.fold(folding)
    await this.store.folded(folding)
  }

  scheduleCompaction(): void {
    const key = this.store.dir
    if (maintenance.has(key)) return
    const task = this.compact(false)
      .then(() => {})
      .catch(async (error: unknown) => {
        await atomicWrite(
          path.join(this.store.stateDir, 'compaction.json'),
          JSON.stringify({
            error:
              error instanceof Error
                ? apiErrorMessage(error)
                : 'Sky could not fold your lessons into the writing rules.',
          }),
        )
      })
      .catch(() => {})
      .finally(() => maintenance.delete(key))
    maintenance.set(key, task)
  }

  async idle(): Promise<void> {
    await maintenance.get(this.store.dir)
  }

  async status() {
    const [rules, edits, history, raw] = await Promise.all([
      this.store.rules(),
      this.lessons?.edits() ?? [],
      this.store.history(),
      readOptional(path.join(this.store.stateDir, 'compaction.json')),
    ])
    const state = raw ? (JSON.parse(raw) as { error?: string | null }) : null
    const isDefaultRules = rules.text.trim() === DEFAULT_VOICE_RULES.trim()
    const latest = history[0]
    return {
      rules,
      isDefaultRules,
      historyCount: history.length,
      currentVersion: latest
        ? { id: latest.id, version: latest.version, title: latest.title, created: latest.created }
        : null,
      edits,
      compacting: maintenance.has(this.store.dir),
      compactionError: state?.error ?? null,
    }
  }
}
