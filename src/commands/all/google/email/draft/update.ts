/**
 * google:email:draft:update — rewrite a waiting Gmail draft in place.
 * The revision loop behind "let's work on it": new/reply file the draft
 * once, update replaces its body, and the headers — recipient, subject,
 * reply threading — carry forward unless overridden. Sending stays a
 * human act in Gmail.
 */

import open from 'open'
import colors from 'picocolors'
import { AIChatTool, ApprovalBlocked } from '#commands/lib/AIChatTool.ts'
import type CommandContext from '#commands/lib/core/CommandContext.ts'
import type { OutputHandler } from '#commands/lib/output/OutputHandler.ts'
import { Arg, ArgOrFlag, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { attachmentInfo } from '#lib/google/attachments.ts'
import {
  AccountResolutionError,
  draftUrl,
  getDraft,
  parseRecipients,
  renderEmailHtml,
  updateDraft,
} from '#lib/google/mod.ts'
import type { GmailAddress, GmailDraft } from '#lib/google/mod.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { accountSwitchNote } from '../../lib/resolveClient.ts'
import { findOwningGmailClient } from '../lib/resolveGmailClient.ts'
import { attachmentsFlag, draftAttachments, retainedAttachments, showAttachments } from './lib/attachments.ts'

const params = {
  attachments: attachmentsFlag,
  draftId: Arg.string('The draft id (from google:email:draft:new or google:email:draft:reply)'),
  body: ArgOrFlag.string(
    'The FULL replacement message as you would type it in Gmail: short paragraphs separated by blank lines, lines never hard-wrapped; markdown renders',
    { short: 'b', required: true, position: 1 },
  ),
  to: Flag.string('Override the recipient(s), comma-separated (default: kept from the draft)', { short: 't' }),
  subject: Flag.string('Override the subject (default: kept from the draft)', { short: 's' }),
  account: Flag.string(
    'Google account to try first — the `account` the draft was created in (email or unique part of it); left out, Sky finds the mailbox the draft is in',
    { short: 'a' },
  ),
  noOpen: Flag.bool('Do not open the draft in the browser', { default: false }),
}

type Params = InferParams<typeof params>
type Result = {
  report: string
  url: string
  draftId: string
  attachments?: ReturnType<typeof attachmentInfo>[]
  /** The mailbox the draft waits in */
  account: string
  /** Set when another account was tried first and did not hold the draft */
  accountNote?: string
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'google:email:draft:update': { params: Params; result: Result }
  }
}

/** The mailbox a waiting draft is in, with the draft as it stands — the rewrite happens there. */
function findDraft(secrets: SecretsProvider, draftId: string, requested: string | undefined) {
  return findOwningGmailClient({
    secrets,
    requested,
    what: `Gmail draft ${draftId}`,
    attempt: (client) => getDraft(client, draftId),
  })
}

/**
 * Rewrites a draft and nothing else: drafts.update stores content, and
 * this command never calls a send endpoint.
 */
@AIChatTool({ needsApproval: true })
export default class GoogleEmailDraftUpdateTask extends Command {
  static override description: CommandDescription = {
    name: 'google:email:draft:update',
    description:
      'Replace the text of a waiting Gmail draft — the revision step after google:email:draft:new or ' +
      'google:email:draft:reply. It is never sent: the reworded draft keeps waiting in Gmail for the user to ' +
      'review and send by hand. Pass the draftId the create returned and the FULL new body (it replaces, not ' +
      'appends). Recipients, subject, reply threading and existing attachments carry forward. Pass only additional files in attachments. The draft is rewritten in the mailbox ' +
      'it waits in; `account` in the result says which.',
    usage: [
      'sky google:email:draft:update <draft-id> "Reworked: Thursday works after all — details below."',
      'sky google:email:draft:update <draft-id> -b "..." -s "New subject"',
    ],
    params,
  }

  static async formatApproval(
    input: Record<string, unknown>,
    output: OutputHandler,
    context?: CommandContext,
  ): Promise<void> {
    const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '')
    const found = context
      ? await findDraft(context.secrets, text('draftId'), text('account') || undefined).catch(() => {
          throw new ApprovalBlocked(
            'Could not verify the Gmail draft. Check Drafts in the selected account. The draft is unchanged.',
          )
        })
      : undefined
    const message = found?.value.message
    output.log('')
    output.log(colors.bold('Rewrite this Gmail draft? (never sent — you send it from Gmail)'))
    output.log('')
    if (found) output.log(`  From:  ${found.client.email}`)
    output.log(`  Draft: ${text('draftId') || '(no id)'}`)
    output.log(`  To:    ${text('to') || message?.to?.map((entry) => entry.address).join(', ') || '(none yet)'}`)
    if (message?.cc?.length) output.log('  Cc:    ' + message.cc.map((entry) => entry.address).join(', '))
    if (message?.bcc?.length) output.log('  Bcc:   ' + message.bcc.map((entry) => entry.address).join(', '))
    output.log(`  Subject: ${text('subject') || message?.subject || '(no subject)'}`)
    await showAttachments(input, output, context, JSON.stringify([found?.client.email, message?.id]), message)
    output.log('')
    output.log(colors.dim('---'))
    output.log(text('body').replace(/^/gm, '  '))
    output.log(colors.dim('---'))
    output.log('')
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output, secrets } = context
    const text = args.body?.trim()
    if (!text) {
      return CommandResult.fail('Provide the replacement text, e.g. sky google:email:draft:update <draft-id> "..."')
    }

    let found
    try {
      found = await findDraft(secrets, args.draftId, args.account)
    } catch (err) {
      if (err instanceof AccountResolutionError) return CommandResult.fail(err.message)
      return CommandResult.error(err as Error, 'Gmail draft update failed')
    }
    const { client, value: existing } = found

    let updated: GmailDraft
    let attachments
    try {
      const { message } = existing

      let to: GmailAddress[]
      try {
        to = args.to ? parseRecipients(args.to) : (message.to ?? [])
      } catch (err) {
        return CommandResult.fail((err as Error).message)
      }

      // A reply draft keeps its thread; a fresh draft's threadId is its own
      // message id, which drafts.update must not echo back.
      const isReply = Boolean(message.inReplyTo)
      const additions = await draftAttachments(args.attachments, context, JSON.stringify([client.email, message.id]))
      attachments = [...(await retainedAttachments(client, message)), ...additions]
      context.signal?.throwIfAborted()
      updated = await updateDraft(
        client,
        args.draftId,
        {
          to,
          cc: message.cc,
          bcc: message.bcc,
          attachments,
          subject: args.subject?.trim() || message.subject,
          inReplyTo: message.inReplyTo,
          references: message.references,
          html: renderEmailHtml(text),
        },
        isReply ? { threadId: message.threadId } : {},
      )
    } catch (err) {
      return CommandResult.error(err as Error, 'Gmail draft update failed')
    }

    const url = draftUrl(client.email, updated.messageId)
    if (!args.noOpen) open(url).catch(() => undefined)

    const accountNote = accountSwitchNote(found)
    const report = `Gmail draft rewritten (not sent) in ${client.email} — ${url}`
    output.log('')
    if (accountNote) output.log(accountNote)
    output.log(report)
    return CommandResult.success({
      report,
      url,
      draftId: updated.id,
      ...(attachments.length && { attachments: attachments.map(attachmentInfo) }),
      account: client.email,
      ...(accountNote ? { accountNote } : {}),
    })
  }
}
