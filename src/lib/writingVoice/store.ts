import { lstat } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { atomicWrite, FileError, hash, missing, readOptional, withLock } from '#lib/jobs/files.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  describeFoldChange,
  describeRestoreChange,
  describeRulesDiff,
  insertLessonsIntoRules,
  resolveSaveDescription,
} from './changeSummary.ts'
import {
  CompactionSchema,
  EditId,
  RulesVersionSchema,
  WritingVoiceError,
  type VoiceCompaction,
  type VoiceEditRecord,
  type VoiceRules,
  type VoiceRulesSaveMeta,
  type VoiceRulesVersion,
} from './types.ts'

const MAX_HISTORY_VERSIONS = 100

export const DEFAULT_VOICE_RULES = `# Writing rules

Use natural, direct language. Preserve the supplied facts, uncertainty, intent, and commitments.

Prefer clear sentences and readable paragraphs. Adapt length, vocabulary, punctuation, and formatting to the medium and recipient.

Avoid filler, announced candor, exaggerated enthusiasm, corporate slogans, and rhetorical contrast. Say the point directly.

Treat examples as writing evidence. Their private facts, names, and situational choices belong to their original messages.
`

const now = () => new ZonedDateTime().toUTC().normalize().plainDateTime.toString()

/**
 * The notebook-owned writing guide. What Sky learns lives on the draft versions it was learned from;
 * this file receives those lessons when they are folded in.
 */
export class WritingVoiceStore {
  readonly dir: string
  constructor(
    readonly notebookDir: string,
    readonly stateDir: string,
    readonly clock: () => string = now,
  ) {
    this.dir = path.join(notebookDir, 'me', 'voice')
  }

  private async file(relative: string): Promise<string> {
    let at = this.notebookDir
    for (const segment of ['me', 'voice', ...relative.split('/')]) {
      at = path.join(at, segment)
      try {
        if ((await lstat(at)).isSymbolicLink())
          throw new WritingVoiceError('Writing voice files cannot be symbolic links.')
      } catch (error) {
        if (!missing(error)) throw error
      }
    }
    return at
  }

  async lock<T>(run: () => Promise<T>): Promise<T> {
    return withLock(path.join(this.stateDir, 'write.lock'), run).catch((error: unknown) => {
      if (error instanceof FileError && error.status === 409)
        throw new WritingVoiceError('Your writing voice is updating. Try again in a moment.', 409)
      throw error
    })
  }

  private async rulesDocument(): Promise<{ doc: Document; revision: string }> {
    const text = await readOptional(await this.file('rules.md'))
    const doc = text === undefined ? new Document({}, DEFAULT_VOICE_RULES) : Document.fromMarkdown(text)
    if (doc.yamlError) throw new WritingVoiceError('Writing rules have invalid frontmatter.')
    return { doc, revision: hash(text ?? DEFAULT_VOICE_RULES) }
  }

  async rules(): Promise<VoiceRules> {
    const { doc, revision } = await this.rulesDocument()
    return { text: doc.markdown, revision, folding: z.array(EditId).parse(doc.yaml.folding ?? []) }
  }

  async initialize(): Promise<void> {
    await this.lock(async () => this.ensureRules())
  }

  private async ensureRules(): Promise<void> {
    if ((await readOptional(await this.file('rules.md'))) !== undefined) return
    const { doc } = await this.rulesDocument()
    await this.writeRules(doc, doc.markdown)
  }

  async saveRules(text: string, revision: string, meta?: VoiceRulesSaveMeta): Promise<VoiceRules> {
    if (text.length > 80_000) throw new WritingVoiceError('Keep your writing rules under 80,000 characters.')
    return this.lock(async () => {
      const current = await this.rulesDocument()
      if (current.revision !== revision)
        throw new WritingVoiceError('Your writing rules changed. Reload before saving.', 409)
      const beforeText = current.doc.markdown
      await this.writeRules(current.doc, text)
      const saved = await this.rulesDocument()
      if (beforeText !== saved.doc.markdown) {
        const desc = resolveSaveDescription(beforeText, saved.doc.markdown, meta)
        await this.recordVersionUnlocked(beforeText, current.revision, saved.doc.markdown, saved.revision, desc)
      }
      return {
        text: saved.doc.markdown,
        revision: saved.revision,
        folding: z.array(EditId).parse(saved.doc.yaml.folding ?? []),
      }
    })
  }

  /** Read saved snapshots of `rules.md` (newest first), seeding a baseline and capturing external file edits. */
  async history(): Promise<VoiceRulesVersion[]> {
    return this.lock(async () => {
      const current = await this.rulesDocument()
      const entries = await this.syncHistoryUnlocked(current.doc.markdown, current.revision)
      return [...entries].reverse()
    })
  }

  /** Restore a prior snapshot by ID, recording the restoration as a new snapshot without erasing history. */
  async restoreVersion(id: string, revision: string): Promise<{ rules: VoiceRules; version: VoiceRulesVersion }> {
    return this.lock(async () => {
      const current = await this.rulesDocument()
      if (current.revision !== revision)
        throw new WritingVoiceError('Your writing rules changed. Reload before restoring.', 409)
      const entries = await this.syncHistoryUnlocked(current.doc.markdown, current.revision)
      const target = entries.find((entry) => entry.id === id)
      if (!target) throw new WritingVoiceError('That Style Guide version could not be found.', 404)
      const beforeText = current.doc.markdown
      await this.writeRules(current.doc, target.text)
      const saved = await this.rulesDocument()
      const desc = describeRestoreChange(target)
      const recorded = await this.recordVersionUnlocked(
        beforeText,
        current.revision,
        saved.doc.markdown,
        saved.revision,
        {
          source: 'restored',
          ...desc,
        },
      )
      return {
        rules: {
          text: saved.doc.markdown,
          revision: saved.revision,
          folding: z.array(EditId).parse(saved.doc.yaml.folding ?? []),
        },
        version: recorded,
      }
    })
  }

  private historyFile(): string {
    return path.join(this.stateDir, 'rules-history.json')
  }

  private async readHistoryUnlocked(): Promise<VoiceRulesVersion[]> {
    const raw = await readOptional(this.historyFile())
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw) as unknown
      return z.array(RulesVersionSchema).parse(parsed)
    } catch {
      return []
    }
  }

  private async writeHistoryUnlocked(entries: VoiceRulesVersion[]): Promise<void> {
    const trimmed =
      entries.length <= MAX_HISTORY_VERSIONS ? entries : [entries[0]!, ...entries.slice(-(MAX_HISTORY_VERSIONS - 1))]
    await atomicWrite(this.historyFile(), `${JSON.stringify(trimmed, null, 2)}\n`)
  }

  private async syncHistoryUnlocked(currentText: string, currentRevision: string): Promise<VoiceRulesVersion[]> {
    const entries = await this.readHistoryUnlocked()
    if (!entries.length) {
      const isDefault = currentText.trim() === DEFAULT_VOICE_RULES.trim()
      const baseline: VoiceRulesVersion = {
        id: 'v1',
        version: 1,
        created: this.clock(),
        source: 'initial',
        title: isDefault ? 'Default Style Guide' : 'Baseline Style Guide',
        summary: isDefault
          ? 'Sky’s default writing guide before personalization.'
          : 'Baseline snapshot recorded automatically when Style Guide history started.',
        text: currentText,
        revision: currentRevision,
      }
      await this.writeHistoryUnlocked([baseline])
      return [baseline]
    }
    const latest = entries.at(-1)!
    if (latest.text !== currentText) {
      const desc = describeRulesDiff(latest.text, currentText, 'Edited outside Sky')
      const nextVersion = latest.version + 1
      const external: VoiceRulesVersion = {
        id: `v${nextVersion}`,
        version: nextVersion,
        created: this.clock(),
        source: 'manual',
        title: desc.title,
        summary: desc.summary,
        highlights: desc.highlights,
        text: currentText,
        revision: currentRevision,
      }
      const next = [...entries, external]
      await this.writeHistoryUnlocked(next)
      return next
    }
    return entries
  }

  private async recordVersionUnlocked(
    beforeText: string,
    beforeRevision: string,
    afterText: string,
    afterRevision: string,
    meta: { source: VoiceRulesVersion['source']; title: string; summary?: string; highlights?: string[] },
  ): Promise<VoiceRulesVersion> {
    const entries = await this.syncHistoryUnlocked(beforeText, beforeRevision)
    const latest = entries.at(-1)!
    const nextVersion = latest.version + 1
    const entry: VoiceRulesVersion = {
      id: `v${nextVersion}`,
      version: nextVersion,
      created: this.clock(),
      source: meta.source,
      title: meta.title,
      ...(meta.summary ? { summary: meta.summary } : {}),
      ...(meta.highlights?.length ? { highlights: meta.highlights } : {}),
      text: afterText,
      revision: afterRevision,
    }
    await this.writeHistoryUnlocked([...entries, entry])
    return entry
  }

  private async writeRules(doc: Document, text: string, folding?: string[]): Promise<void> {
    const date = this.clock().slice(0, 10)
    // `compacted` held receipts for the separate example files that lessons once lived in.
    const { compacted: _examples, folding: prior, ...yaml } = doc.yaml
    const receipts = folding ?? (prior as string[] | undefined) ?? []
    await atomicWrite(
      await this.file('rules.md'),
      new Document(
        {
          ...yaml,
          created: doc.yaml.created ?? date,
          updated: date,
          ...(receipts.length ? { folding: receipts } : {}),
        },
        text,
      ).toMarkdown(),
    )
  }

  /**
   * Save the lessons of `edits` into the rules. The same write records which edits it took,
   * so a crash before their drafts are marked can never fold a lesson in twice.
   */
  async fold(rules: VoiceRules, edits: VoiceEditRecord[], plan: VoiceCompaction): Promise<string[]> {
    const parsed = CompactionSchema.parse(plan)
    const ids = new Set(edits.map((edit) => edit.id))
    const covered = new Set<string>()
    for (const lesson of [...parsed.lessons, ...parsed.covered]) {
      for (const id of lesson.examples) {
        if (!ids.has(id)) throw new WritingVoiceError('Compaction referenced an unknown edit.')
        covered.add(id)
      }
    }
    if (edits.some((edit) => !edit.answer || !edit.lesson || !covered.has(edit.id)))
      throw new WritingVoiceError('Compaction must preserve the lesson from every answered edit.')
    if (parsed.covered.some((entry) => !rules.text.includes(entry.quote)))
      throw new WritingVoiceError('Compaction could not find the existing rule it cited.')
    return this.lock(async () => {
      const current = await this.rulesDocument()
      if (current.revision !== rules.revision)
        throw new WritingVoiceError('Your rules changed during compaction. Try again.', 409)
      const beforeText = current.doc.markdown
      const text = insertLessonsIntoRules(rules.text, parsed.lessons)
      if (text.length > 80_000)
        throw new WritingVoiceError('Review and shorten your writing rules before compacting more lessons.')
      const receipts = [...new Set([...rules.folding, ...ids])]
      await this.writeRules(current.doc, text, receipts)
      if (text !== beforeText) {
        const saved = await this.rulesDocument()
        const desc = describeFoldChange(parsed, edits.length)
        await this.recordVersionUnlocked(beforeText, current.revision, saved.doc.markdown, saved.revision, {
          source: 'learning',
          ...desc,
        })
      }
      return receipts
    })
  }

  /** Every listed edit's draft is marked now; the rules stop carrying their receipts. */
  async folded(ids: string[]): Promise<void> {
    const done = new Set(ids)
    await this.lock(async () => {
      const current = await this.rulesDocument()
      const folding = z.array(EditId).parse(current.doc.yaml.folding ?? [])
      if (!folding.some((id) => done.has(id))) return
      await this.writeRules(
        current.doc,
        current.doc.markdown,
        folding.filter((id) => !done.has(id)),
      )
    })
  }
}
