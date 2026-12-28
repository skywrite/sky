import { folderLabels, type FolderAccess } from '#lib/agents/folders/protocol.ts'
import type { ResourceNeed } from '#lib/agents/interview.ts'
import { answer, type Draft } from './brief.ts'

// Earlier sessions and manual briefs have no structured suggestions. Keep those
// usable without running the interview again or giving the agent any access.
function fromText(draft: Draft) {
  const needs = new Set<ResourceNeed>()
  const brief = draft.turns.at(-1)?.reply.brief
  const text = [
    draft.outcome,
    ...draft.turns.map(answer),
    draft.edits.outcome ?? brief?.outcome,
    draft.edits.responsibilities ?? brief?.responsibilities,
  ].join('\n')
  if (/\b(?:buy|purchase|place (?:an? )?orders?)\b/i.test(text)) needs.add('purchasing')
  if (/\b(?:my|our|google|shared) calendars?\b/i.test(text)) needs.add('calendars')
  if (/\b(?:datasets?|csv|sqlite|tracking metrics)\b/i.test(text)) needs.add('datasets')
  if (!/\b(?:(?:sub[- ]?)?folders?|director(?:y|ies))\b/i.test(text)) return needs
  if (
    /\b(?:mail|email|gmail|outlook|drive|dropbox|github|staff|company|no local) (?:folders?|director(?:y|ies))\b/i.test(
      text,
    )
  )
    return needs
  needs.add('folder')
  if (/\bsub[- ]?folders?\b/i.test(text)) needs.add('subfolders')
  if (/\b(?:sort|move|rename|organize)\b/i.test(text)) needs.add('move')
  if (/\b(?:new|make|create) (?:\w+ ){0,2}(?:sub[- ]?)?folders?\b/i.test(text)) needs.add('mkdir')
  return needs
}

export function resourceNeeds(draft: Draft) {
  const suggested = draft.turns.at(-1)?.reply.resources
  const needs = suggested ? new Set(suggested) : fromText(draft)
  if (needs.has('mkdir')) needs.add('subfolders')
  if (needs.has('subfolders') || changes.some((key) => needs.has(key))) needs.add('folder')
  return needs
}

const changes = ['mkdir', 'move', 'create', 'modify', 'trash'] as const

export function missingAccess(needs: Set<ResourceNeed>, access: FolderAccess): string[] {
  if (!needs.has('folder')) return []
  return [
    ...(!access.read ? [folderLabels.read] : []),
    ...(needs.has('subfolders') && !access.subfolders ? ['Include subfolders'] : []),
    ...changes.filter((key) => needs.has(key) && access[key] === 'off').map((key) => folderLabels[key]),
  ]
}
