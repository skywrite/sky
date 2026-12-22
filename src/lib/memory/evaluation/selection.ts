import { estimateTokens } from '#shared/models/AI/ContextAssembler/mod.ts'
import { CONSOLIDATE_POLICY } from '#shared/models/Memory/consolidate.ts'
import {
  availableToLegacyReaders,
  loadMemories,
  MEMORY_BLOCK,
  renderPreferenceBlock,
  type StoredMemory,
} from '#shared/models/Memory/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { Request } from './cases.ts'
import type { ReplayStore } from './store.ts'

export interface Guidance {
  body: string
  channel: 'standing' | 'document' | 'specialist'
  basis: StoredMemory['basis']
  sources: string[]
}

export function guidanceText(item: Guidance) {
  const label = item.basis === 'inferred' ? 'Inferred from ' + item.sources.length + ' chats. ' : ''
  return '- ' + label + item.body
}

function exclusion(note: StoredMemory, request: Request, day: PlainDate) {
  if (note.through) {
    if (day.ymd > note.through) return 'past its end date'
  } else if (note.freshness) {
    const maxDays =
      note.kind === 'thread'
        ? CONSOLIDATE_POLICY.threadMaxAgeDays
        : note.kind === 'observation'
          ? CONSOLIDATE_POLICY.observationMaxAgeDays
          : undefined
    if (maxDays !== undefined && note.freshness < day.addDays(-maxDays).ymd) return 'expired'
  }
  const scope = note.scope
  if (scope?.purposes && !scope.purposes.includes(request.purpose)) return 'different purpose'
  for (const key of ['project', 'recipient', 'task'] as const) {
    if (scope?.[key] && scope[key] !== request[key]) return 'missing or different ' + key
  }
  return undefined
}

export async function select(store: ReplayStore, request: Request, day: PlainDate) {
  const notes = await loadMemories(store.memoryDir)
  const guidance: Guidance[] = []
  const excluded: { body: string; reason: string }[] = []
  const standing = new Set<string>()
  if (store.arm === 'current' && request.purpose === 'answer') {
    renderPreferenceBlock(notes, (entry) => standing.add(entry.slug))
  }
  let tokens = 0
  for (const note of notes) {
    let channel: Guidance['channel'] = request.purpose === 'answer' ? 'document' : 'specialist'
    let reason: string | undefined
    if (store.arm === 'current') {
      if (!availableToLegacyReaders(note)) reason = 'unavailable to current readers'
      else if (standing.has(note.slug)) channel = 'standing'
      else if (request.purpose === 'answer' && request.documents?.includes(note.summary)) channel = 'document'
      else if (request.purpose !== 'voice') reason = 'outside current reader'
    } else {
      reason = exclusion(note, request, day)
      if (request.purpose === 'answer' && note.delivery === 'core') channel = 'standing'
    }
    const item: Guidance = {
      body: note.body,
      basis: note.basis,
      channel,
      sources: await store.sources(note.summary, note.body),
    }
    const cost = estimateTokens(guidanceText(item))
    if (store.arm === 'proposed' && tokens + cost > MEMORY_BLOCK.maxTokens) reason ??= 'budget'
    if (reason) excluded.push({ body: note.body, reason })
    else {
      guidance.push(item)
      tokens += cost
    }
  }
  return { guidance, excluded, tokens }
}
