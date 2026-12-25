import type { Character, CharacterRequest } from '#lib/agents/character.ts'
import { agentKey, agentName, type AgentsReport } from '#lib/agents/types.ts'
import { request } from '../request.ts'
import type { Draft, Plan } from './brief.ts'

export function available(name: string, report: AgentsReport) {
  const key = agentKey(name)
  return key !== 'new' && !report.agents.some((a) => a.key === key || agentKey(a.name) === key)
}

function preference(draft: Draft) {
  const subject = draft.turns.at(-1)?.reply.portraitSubject
  return subject === 'man' || subject === 'woman' ? subject : 'unspecified'
}

function previousNames(draft: Draft, replace?: string) {
  const previous = draft.identity?.previous ?? []
  return replace === undefined ? previous : [...previous, agentKey(replace)].slice(-64)
}

function reusable(draft: Draft) {
  const saved = draft.identity
  if (!saved) return false
  if (!saved.subject) return true // The owner wrote their own description.
  const preferred = preference(draft)
  return saved.subject !== 'androgynous' && (preferred === 'unspecified' || saved.subject === preferred)
}

function placeholderName(free: (name: string) => boolean) {
  let index = 1
  while (!free('Assistant ' + index)) index++
  return 'Assistant ' + index
}

// Generate text only on the way to a new review or on explicit regeneration.
// Neither access choices nor the names of the owner's other agents leave the browser.
export function identityInput(draft: Draft, { fields }: Plan, replace?: string): CharacterRequest {
  const requested = draft.edits.name ?? draft.turns.at(-1)?.reply.brief.name
  return {
    ...(requested && replace === undefined && { name: requested }),
    role: fields.role.trim(),
    outcome: fields.outcome.trim(),
    personality: fields.personality.trim(),
    subject: preference(draft),
    previous: previousNames(draft, replace).slice(-8),
  }
}

export async function suggestIdentity(
  draft: Draft,
  plan: Plan,
  report: AgentsReport,
  signal: AbortSignal,
  replace?: string,
) {
  if (replace === undefined && reusable(draft)) return withIdentity(draft, report)
  const choices = await request<Character[]>('/identity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(identityInput(draft, plan, replace)),
  })
  return withIdentity(draft, report, replace, choices)
}

export function withIdentity(draft: Draft, report: AgentsReport, replace?: string, choices?: Character[]): Draft {
  const requested = draft.edits.name ?? draft.turns.at(-1)?.reply.brief.name
  const explicit = requested && agentName.test(requested) && available(requested, report) ? requested : undefined
  const saved = draft.identity
  const preferred = preference(draft)
  // Preserve manual descriptions, photos and previous suggestions on Back and reload.
  if (saved && replace === undefined && reusable(draft)) {
    const name = explicit ?? saved.name
    return name === saved.name ? draft : { ...draft, identity: { ...saved, name } }
  }

  const previous = previousNames(draft, replace)
  const free = (name: string) => available(name, report) && !previous.includes(agentKey(name))
  const choice = choices?.find((c) => free(c.name) && (preferred === 'unspecified' || c.subject === preferred))
  if (choices && !choice) throw new Error('Sky couldn’t suggest an available name. Edit it or try Regenerate again.')

  // Keep the setup editable if the model is offline, with a clearly marked placeholder.
  const name =
    (replace === undefined && explicit) ||
    choice?.name ||
    (replace === undefined && saved?.name) ||
    placeholderName(free)
  const subject = preferred === 'unspecified' ? (choice?.subject ?? 'man') : preferred
  const appearance =
    (subject === 'man' ? 'Man, ' : 'Woman, ') + (choice?.description ?? 'natural expression, professional headshot')
  const identity: NonNullable<Draft['identity']> =
    draft.photoRevision && saved && saved.subject !== 'androgynous'
      ? { ...saved, name, previous }
      : { name, subject, appearance, previous, ...(!choice && { placeholder: true }) }
  if (replace === undefined) return { ...draft, identity }
  return { ...draft, identity, edits: { ...draft.edits, name } }
}
