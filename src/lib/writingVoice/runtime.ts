import * as path from 'node:path'
import { hash } from '#lib/jobs/files.ts'
import { fetchRecipientPriorities } from '#lib/service/documents.ts'
import { WritingVoice } from './agent.ts'
import { WritingDraftStore } from './drafts.ts'
import { WritingVoiceStore } from './store.ts'

const voiceOf = (config: { DIR_BASE: string; DIR_STATE: string }): WritingVoice =>
  new WritingVoice(
    new WritingVoiceStore(
      config.DIR_BASE,
      path.join(config.DIR_STATE, 'writing-voice', hash(config.DIR_BASE).slice(0, 16)),
    ),
    undefined,
    fetchRecipientPriorities,
  )

/** The notebook's shared draft store, for places that draft and learn from edits. */
export function createWritingLessons(config: { DIR_BASE: string; DIR_STATE: string }): WritingDraftStore {
  return new WritingDraftStore(voiceOf(config))
}

/** A writer for callers that only draft. Its lessons still come from the notebook's drafts. */
export function createWritingVoice(config: { DIR_BASE: string; DIR_STATE: string }): WritingVoice {
  return createWritingLessons(config).voice
}

export function createWritingDrafts(config: { DIR_BASE: string; DIR_STATE: string }): WritingDraftStore {
  return new WritingDraftStore(voiceOf(config))
}
