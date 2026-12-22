import * as path from 'node:path'
import { rememberMemory } from '#commands/lib/chat/memoryTools.ts'
import { markdownLines } from '#shared/models/Chat/document/shape.ts'
import { packedMemoryTurns } from '#shared/models/Chat/enrich.ts'
import { planConsolidation } from '#shared/models/Memory/consolidate.ts'
import { loadMemories, memoryRevision, type MemoryMetadata, type StoredMemory } from '#shared/models/Memory/mod.ts'
import { MemoryState, resolveMemoryCitation, type MemoryCitation } from '#shared/models/Memory/state.ts'
import { applyMemoryOps, memoryRevisions, type MemoryOp } from '#shared/models/Memory/write.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { Filing, Rule } from './cases.ts'

export type Arm = 'current' | 'proposed'

function sourceKey({ chat, turn, digest }: Pick<MemoryCitation, 'chat' | 'turn' | 'digest'>) {
  return memoryRevision(JSON.stringify([chat, turn, digest]))
}

function fact(rule: Rule) {
  return { kind: rule.kind ?? 'preference', summary: rule.key, body: rule.body }
}

/** Model proposals can point inside pasted text. Verify the actual span against the original user turn. */
export function authoredSpan(text: string, quote: string) {
  const start = text.indexOf(quote)
  if (!quote.trim() || start < 0 || text.indexOf(quote, start + 1) >= 0) return
  for (const line of markdownLines(text)) {
    if (line.end <= start || line.start >= start + quote.length) continue
    if (!line.structural || /^\s*>/.test(line.text) || line.text.includes('<!--')) return
  }
  return { start, end: start + quote.length }
}

/** A deliberately small counterfactual policy. No application reader or writer uses the experiment. */
export class ReplayStore {
  readonly memoryDir: string
  readonly state: MemoryState
  private readonly ids = new Map<string, string>()
  private readonly suppressed = new Set<string>()
  private readonly timestamps = new Map<string, string>()
  private readonly trashDir: string

  constructor(
    private readonly root: string,
    readonly arm: Arm,
  ) {
    this.memoryDir = path.join(root, 'ai', 'memory')
    this.state = new MemoryState(path.join(root, 'state'))
    this.trashDir = path.join(root, 'trash')
  }

  private async apply(when: string, source: string, ops: MemoryOp[], entries?: StoredMemory[]) {
    const snapshot = entries ?? (await loadMemories(this.memoryDir))
    return applyMemoryOps({
      memoryDir: this.memoryDir,
      trashDir: this.trashDir,
      when,
      source,
      ops,
      expectedRevisions: memoryRevisions(snapshot),
    })
  }

  private async save(rule: Rule, when: string, chat: string, metadata?: MemoryMetadata) {
    const slug = this.ids.get(rule.key)
    const op: MemoryOp = slug
      ? { op: 'update', slug, ...fact(rule), metadata }
      : { op: 'create', ...fact(rule), metadata }
    const [outcome] = await this.apply(when, chat, [op])
    if (!outcome.slug || outcome.outcome !== 'applied')
      throw new Error('Replay failed to save ' + rule.key + '. ' + outcome.reason)
    this.ids.set(rule.key, outcome.slug)
    return outcome.slug
  }

  async file(event: Filing, when: string): Promise<string[]> {
    const { chat, proposals, remember } = event
    const actions: string[] = []
    if (remember) {
      const receipt = await rememberMemory(fact(remember), {
        notebookDir: this.root,
        memoryDir: this.memoryDir,
        source: chat,
        when: () => when,
      })
      if (!receipt.success) throw new Error('Replay failed to read back the explicit save.')
      this.ids.set(remember.key, receipt.memory.id)
      actions.push('Explicit save verified. ' + receipt.memory.body)
    }
    if (event.temporary) return [...actions, 'Skipped passive capture in a temporary chat.']

    const turns = event.turns.map((message, i) => {
      const id = chat + '/' + i
      if (!this.timestamps.has(id)) this.timestamps.set(id, when)
      return { ...message, when: this.timestamps.get(id) }
    })
    if (this.arm === 'current') {
      const packed = packedMemoryTurns(turns)
      for (const { rule, turn, quote, withdraw } of event.current) {
        if (!packed[turn]?.includes(quote)) continue
        if (withdraw) {
          await this.retire(rule.key, when)
          actions.push('Withdrew. ' + rule.body)
        } else {
          await this.save(rule, when, chat)
          actions.push('Saved. ' + rule.body)
        }
      }
      return actions
    }

    for (const { rule, turn, quote, signal, relation = 'supports' } of proposals) {
      const message = turns[turn]
      const span = message?.role === 'user' && authoredSpan(message.content, quote)
      if (!span || this.suppressed.has(sourceKey({ chat, turn, digest: memoryRevision(quote) }))) continue
      const { added, record } = await this.state.record({ chat, turn, ...span }, turns, {
        claim: rule.key,
        proposal: { ...fact(rule), scope: rule.scope, through: rule.through },
        signal,
        relation,
        model: 'recorded',
        policyVersion: 'comparison-v1',
      })
      if (!added) continue
      if (resolveMemoryCitation(record.source, chat, turns) !== quote)
        throw new Error('Could not verify the teaching turn.')
      if (relation === 'contradicts') {
        await this.retire(rule.key, when)
        actions.push('Withdrew. ' + rule.body)
        continue
      }
      const stated = signal === 'instruction' || signal === 'correction' || signal === 'request'
      const sources = await this.sources(rule.key, rule.body)
      if (
        !stated &&
        (signal === 'edit' ||
          !rule.scope ||
          fact(rule).kind !== 'preference' ||
          sources.length < 2 ||
          this.ids.has(rule.key))
      ) {
        actions.push('Candidate only. ' + rule.body)
        continue
      }
      const basis = stated ? 'stated' : 'inferred'
      await this.save(rule, when, chat, {
        basis,
        scope: rule.scope,
        through: rule.through,
        delivery: stated && !rule.scope ? 'core' : 'relevant',
      })
      actions.push((stated ? 'Stated. ' : 'Inferred from ' + sources.length + ' chats. ') + rule.body)
    }
    return actions
  }

  async sources(key: string, body: string) {
    const records = await this.state.observations(key)
    return [
      ...new Set(
        records
          .filter(
            ({ interpretation: i }) => i.signal !== 'edit' && i.relation !== 'contradicts' && i.proposal?.body === body,
          )
          .map(({ source }) => source.chat),
      ),
    ].sort()
  }

  private async retire(key: string, when: string) {
    const slug = this.ids.get(key)
    if (!slug) throw new Error('Missing replay note to retire.')
    const [outcome] = await this.apply(when, 'withdrawal', [{ op: 'delete', slug, reason: 'Explicitly withdrawn' }])
    if (outcome.outcome !== 'applied') throw new Error('Could not retire the replay note.')
    this.ids.delete(key)
  }

  async forget(key: string, when: string) {
    await this.retire(key, when)
    const observations = await this.state.observations(key)
    if (observations.length) {
      for (const { source } of observations) this.suppressed.add(sourceKey(source))
      const { trashFile } = await import('#service/handler/attachments/keep.ts')
      await trashFile(path.join(this.state.dir, 'evidence', memoryRevision(key)), this.trashDir)
    }
  }

  /** Exercise the real revision checks and the gap between publishing a survivor and retiring a source. */
  async merge(when: string, fault: 'edited' | 'interrupted') {
    const a = 'Use a numbered list.'
    const b = fault === 'edited' ? 'End with a question.' : 'Start with a heading.'
    const edit = 'Use a bulleted list.'
    const body = a + ' ' + b
    const keep = await this.save({ key: fault + '-first', body: a }, when, 'legacy')
    const other = await this.save({ key: fault + '-second', body: b }, when, 'legacy')
    const entries = await loadMemories(this.memoryDir)
    const { ops } = planConsolidation({
      entries,
      today: PlainDate.from(when.slice(0, 10)),
      usage: new Map(),
      usageAvailable: false,
      merges: [{ keep, absorb: [other], summary: 'Lists', body }],
    })
    if (ops.length !== 2) throw new Error('Expected a two-step merge.')
    if (fault === 'edited') await this.apply(when, 'editor', [{ op: 'update', slug: keep, body: edit }])
    const outcomes = await this.apply(when, 'merge', fault === 'edited' ? ops : ops.slice(0, 1), entries)
    const after = await loadMemories(this.memoryDir)
    const target = after.find((note) => note.slug === keep)
    const source = after.find((note) => note.slug === other)
    return (
      source?.body === b &&
      (fault === 'edited'
        ? target?.body === edit && outcomes.every((item) => item.outcome === 'skipped')
        : target?.body === body && outcomes[0].outcome === 'applied')
    )
  }
}
