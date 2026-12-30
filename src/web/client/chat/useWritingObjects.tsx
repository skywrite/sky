import { useMemo } from 'react'
import { emailDownloads, type EmailFileRef } from '#lib/messaging/emailFiles.ts'
import type { WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import type { BranchPoint } from '../../../service/handler/chat/branchPoint.ts'
import { objectTimeline, type ObjectVersion, type ReplyPart } from '../conversation/objects.ts'
import type { ThreadState } from './chat.tsx'
import { ChatWritingDraft, writingDraftAnchor } from './chatWritingDraft.tsx'
import { useWritingDrafts, writingDraftReplies, writingDraftRequest, type DraftSnapshot } from './chatWritingDrafts.ts'
import { initialEmail } from './emailRecipients.ts'
import { useMessageDelivery } from './useMessageDelivery.ts'

export function useWritingObjects(
  state: ThreadState,
  replyMode: boolean,
  onReplyThread: ((point: BranchPoint, draftId?: string) => void) | undefined,
  report: (error: string) => void,
) {
  const { id: chatId, turns, runs, inherited, phase } = state
  const busy = phase !== 'idle'
  const { drafts, chatFiles, update, error } = useWritingDrafts(chatId, turns.length + ':' + phase)
  const { positions, quotes } = useMemo(
    () => writingDraftReplies(drafts, turns, runs, busy, replyMode ? inherited - 1 : undefined),
    [drafts, turns, runs, busy, replyMode, inherited],
  )
  const downloads = useMemo(() => {
    const merged = new Map<string, EmailFileRef>()
    for (const file of emailDownloads(runs)) merged.set(file.key, file)
    for (const file of chatFiles) {
      const prior = merged.get(file.key)
      merged.set(file.key, prior ? { ...prior, ...file, url: file.url ?? prior.url } : file)
    }
    for (const draft of drafts) {
      for (const file of draft.input.attachments ?? []) {
        if (!merged.has(file.key)) merged.set(file.key, file)
      }
    }
    return [...merged.values()]
  }, [runs, chatFiles, drafts])
  const delivery = useMessageDelivery(chatId, (draft) => initialEmail(draft, turns, positions, drafts), downloads)
  async function ask(draft: WritingDraftView) {
    const point = turns[positions.get(draft.id)!]?.branchPoint
    if (!replyMode && point && onReplyThread) {
      onReplyThread(point, draft.id)
      return
    }
    try {
      update(await writingDraftRequest(chatId, draft.id, { action: 'focus' }))
      window.dispatchEvent(new CustomEvent('sky-draft-focus', { detail: chatId }))
    } catch (error) {
      report((error as Error).message)
    }
  }
  const card = (draft: WritingDraftView, snapshot?: DraftSnapshot) => (
    <ChatWritingDraft
      chatId={chatId}
      draft={draft}
      snapshot={snapshot}
      disabled={busy}
      onChange={update}
      delivery={delivery}
      onAsk={replyMode ? undefined : (record) => void ask(record)}
    />
  )

  const kind = 'writing'
  const versions: ObjectVersion[] = []
  const inline = new Map<number, ReplyPart[]>()
  const byId = new Map(drafts.map((draft) => [draft.id, draft]))
  for (const draft of drafts) {
    const origin = draft.turn * 2 - 1
    const at = positions.get(draft.id)!
    if (origin !== at && (origin < 0 || !replyMode) && draft.versions[0])
      versions.push({ kind, id: draft.id, at: origin, snapshot: card(draft, draft.versions[0]) })
    // Before the first turn or after a tool-only reply, there is no assistant body to attach to.
    versions.push({ kind, id: draft.id, at: Math.min(at, turns.length), editor: card(draft) })
  }
  for (const [at, parts] of quotes) {
    const seen = new Set<string>()
    inline.set(
      at,
      parts.map((part) => {
        if ('html' in part) return part
        const id = part.draftId
        if (!seen.has(id) && positions.get(id) !== at) {
          const snapshot = replyMode ? (
            <p className="sky-writing-draft-reference">
              <a href={'#' + writingDraftAnchor(chatId, id)}>View current draft ↑</a>
            </p>
          ) : (
            card(byId.get(id)!, part)
          )
          versions.push({ kind, id, at, snapshot })
        }
        seen.add(id)
        return { kind, id }
      }),
    )
  }
  return { replies: objectTimeline(versions, inline), error: drafts.length ? error : '' }
}
