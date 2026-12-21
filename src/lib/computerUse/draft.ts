import * as path from 'node:path'
import { z } from 'zod'
import type { GoogleClient } from '#lib/google/client.ts'
import { renderEmailHtml } from '#lib/google/emailHtml.ts'
import { createDraft, draftUrl, getDraft, getMessageAttachment } from '#lib/google/gmail.ts'
import { gmailReply } from '#lib/google/reply.ts'
import { GmailReplyId, mailbox } from '#lib/messaging/email.ts'
import { digest, readArtifact } from './files.ts'
import { NotSubmitted, runOperation } from './journal.ts'
import { LocalBlock, type NativeDriver } from './mac/protocol.ts'
import { taskResult, type Artifact, type TaskResult } from './result.ts'

export const replyRequest = GmailReplyId.extend({
  account: mailbox,
  to: mailbox,
  exportCall: z.string().min(1).max(200),
  documentId: z.string().min(1).max(120),
  revision: z.string().min(1).max(64),
  body: z
    .string()
    .trim()
    .min(1)
    .max(1600)
    .refine((s) => !/[\p{Cf}\u0000-\u0008\u000b-\u001f]/u.test(s)),
}).strict()
export type ReplyRequest = z.infer<typeof replyRequest>
export interface DraftHost {
  directory: string
  callId: string
  planId?: string
  signal: AbortSignal
  driver: NativeDriver
  client: (account: string) => Promise<GoogleClient>
  enabled: () => boolean
}
const normal = (s?: string) => s?.replace(/\r\n/g, '\n').trim()
export async function prepareExportReply(
  req: ReplyRequest,
  artifact: Artifact | undefined,
  host: DraftHost,
): Promise<TaskResult & { url?: string; draftId?: string }> {
  if (
    !artifact ||
    artifact.kind !== 'pdf' ||
    artifact.document?.id !== req.documentId ||
    artifact.document.revision !== req.revision
  )
    return taskResult(
      'blocked',
      'Choose the checked PDF for this exact report and revision from this chat. No draft was created.',
    )
  const { signal, callId, directory } = host
  const file = artifact.path
  const filename = path.basename(file)
  const active = () => {
    if (signal.aborted || !host.enabled())
      throw new NotSubmitted('Draft preparation stopped. Your PDF is still available.')
  }
  try {
    active()
    const client = await host.client(req.account)
    if (client.email.toLowerCase() !== req.account.toLowerCase()) throw new Error()
    const { reply, inReplyTo, references } = await gmailReply(client, req)
    if (reply.to.toLowerCase() !== req.to.toLowerCase())
      throw new LocalBlock(
        'The recipient differs from the original sender. Check the conversation. No draft was created.',
      )
    const html = renderEmailHtml(req.body, { sending: true })
    const details = [
      'Create an unsent draft with this attachment in Gmail?',
      'From  ' + reply.account,
      'To  ' + reply.to,
      'Subject  ' + reply.subject,
      'Thread  ' + req.threadId + ' · message ' + req.messageId,
      'Report  ' + req.documentId + ' · revision ' + req.revision,
      'PDF  ' + file + ' (' + artifact.bytes + ' bytes)',
      req.body,
    ].join('\n\n')
    if (
      /[\p{Cf}]/u.test(details) ||
      [reply.subject, file, req.documentId, req.revision].some((v) => /[\p{Cc}]/u.test(v))
    )
      throw new Error()
    await readArtifact(file, artifact.digest)
    active()
    const consent = await host.driver.select(
      { action: 'review', objective: 'Review the Gmail draft and PDF upload', details },
      signal,
    )
    consent.close()
    active()
    let url: string | undefined
    let draftId: string | undefined
    const result = await runOperation({
      directory,
      callId,
      planId: host.planId,
      signal,
      resource: JSON.stringify(['gmail-draft', client.email, req.threadId, req.messageId, artifact.digest]),
      binding: JSON.stringify([reply.to, reply.subject, html, filename, inReplyTo]),
      prepare: async () => undefined,
      dispatch: async () => {
        const { data } = await readArtifact(file, artifact.digest).catch(() => {
          throw new NotSubmitted('The PDF changed after review. Nothing was uploaded.')
        })
        const fresh = await gmailReply(client, req)
        if (fresh.inReplyTo !== inReplyTo || fresh.reply.to !== reply.to || fresh.reply.subject !== reply.subject)
          throw new NotSubmitted('The conversation changed. Check the original message before preparing a draft.')
        active()
        const draft = await createDraft(
          client,
          {
            from: { address: reply.account },
            to: [{ address: reply.to }],
            subject: reply.subject,
            inReplyTo,
            references,
            html,
            pdf: { filename, data },
          },
          { threadId: req.threadId, retryTransient: false },
        )
        return draft.id
      },
      verify: async (proof) => {
        if (!proof) return
        const { draft, message } = await getDraft(client, proof)
        if (
          draft.id !== proof ||
          message.threadId !== req.threadId ||
          message.from?.address?.toLowerCase() !== reply.account.toLowerCase() ||
          message.inReplyTo !== inReplyTo ||
          !message.labelIds.includes('DRAFT') ||
          message.labelIds.includes('SENT') ||
          message.to?.length !== 1 ||
          message.to[0]?.address?.toLowerCase() !== reply.to.toLowerCase() ||
          message.cc?.length ||
          message.bcc?.length ||
          (message.subject ?? '') !== reply.subject ||
          normal(message.bodyHtml) !== normal(html) ||
          message.attachments.length !== 1
        )
          return
        const attachment = message.attachments[0]!
        if (
          attachment.filename !== filename ||
          attachment.contentType !== 'application/pdf' ||
          digest(await getMessageAttachment(client, message.id, attachment)) !== artifact.digest
        )
          return
        draftId = draft.id
        url = draftUrl(client.email, message.id)
        return { check: 'draft', source: url }
      },
      complete: 'Verified the unsent Gmail reply to ' + reply.to + ' with ' + filename + ' attached. Nothing was sent.',
      recovery:
        'Check Gmail Drafts for ' +
        reply.to +
        ' before continuing. Sky could not verify the draft and will not create another copy. The PDF remains at ' +
        file +
        '.',
    })
    return { ...result, ...(result.success ? { url, draftId } : {}) }
  } catch (error) {
    return taskResult(
      'blocked',
      error instanceof LocalBlock || error instanceof NotSubmitted
        ? error.message
        : 'Check the Gmail account, original thread and verified PDF. No new draft was submitted. The file remains at ' +
            file +
            '.',
    )
  }
}
