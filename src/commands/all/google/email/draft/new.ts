import open from 'open'
import colors from 'picocolors'
import { AIChatTool, ApprovalBlocked } from '#commands/lib/AIChatTool.ts'
import type CommandContext from '#commands/lib/core/CommandContext.ts'
import type { OutputHandler } from '#commands/lib/output/OutputHandler.ts'
import { ArgOrFlag, Command, CommandPlatform, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { attachmentInfo } from '#lib/google/attachments.ts'
import { AccountResolutionError, createDraft, draftUrl, parseRecipients, renderEmailHtml } from '#lib/google/mod.ts'
import type { GmailAddress, GmailDraft } from '#lib/google/mod.ts'
import { resolveGmailClientForNew } from '../lib/resolveGmailClient.ts'
import { attachmentsFlag, draftAttachments, showAttachments } from './lib/attachments.ts'

const params = {
  attachments: attachmentsFlag,
  body: ArgOrFlag.string(
    'The message as you would type it in Gmail: short paragraphs separated by blank lines, lines never hard-wrapped; markdown links, lists and emphasis render',
    { short: 'b', required: true },
  ),
  to: Flag.string('Recipient(s), comma-separated: "Jane Doe <jane@example.com>, bob@example.com"', { short: 't' }),
  cc: Flag.string('Cc recipient(s), comma-separated'),
  bcc: Flag.string('Bcc recipient(s), comma-separated'),
  subject: Flag.string('Subject line', { short: 's' }),
  account: Flag.string('Google account to write from (email or unique part of it); left out, the work account', {
    short: 'a',
  }),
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
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'google:email:draft:new': { params: Params; result: Result }
  }
}

/** The mailbox a call's draft would be written from, resolved as the run resolves it but never asking. */
async function fromAccount(input: Record<string, unknown>, context: CommandContext): Promise<string> {
  const client = await resolveGmailClientForNew({
    secrets: context.secrets,
    requested: typeof input.account === 'string' ? input.account : undefined,
    interactive: false,
  })
  return client.email
}

/**
 * Creates a draft and nothing else: this command never calls a send endpoint.
 * The user reviews and sends the stored draft from Gmail.
 */
@AIChatTool({ needsApproval: true })
export default class GoogleEmailDraftNewTask extends Command {
  static override description: CommandDescription = {
    name: 'google:email:draft:new',
    description:
      'Create a NEW Gmail draft with optional file attachments. The draft waits in Gmail Drafts for the user to ' +
      'review and send by hand. Body is markdown rendered to HTML (paragraphs flow — never hard-wrap lines). ' +
      'Give recipients and a subject when known. Written from the work account unless `account` names another. ' +
      'Returns the account and draftId for google:email:draft:update. Use google:email:draft:reply for an existing thread.',
    descriptionLong: [
      'Files a message under Drafts via the Gmail API, using the OAuth grant',
      'from google:auth (requires the Gmail scope), then opens the draft in the',
      'browser. The body is markdown rendered to HTML, so the draft opens in',
      "Gmail's normal rich compose and paragraphs flow to the reader's width.",
      'Nothing is sent, ever: sending is a separate Gmail endpoint this command',
      'does not call — finish and send from Gmail. Recipients and subject are',
      'optional; add them in Gmail if omitted. Use google:email:draft:reply',
      'to reply within an existing thread. With several accounts connected the',
      'draft is written from the work account unless --account names another.',
    ],
    usage: [
      'sky google:email:draft:new "Hi Jane, can we move the Atlas kickoff to Thursday?" -t jane@example.com -s "Atlas kickoff"',
      'sky google:email:draft:new -b "..." -t "Jane Doe <jane@example.com>, bob@example.com" --cc lead@example.com -s "Weekly update"',
      'sky google:email:draft:new "See the report." -t jane@example.com -a work --attachments Atlas.pdf',
    ],
    params,
  }

  /**
   * A draft whose mailbox cannot be told needs no go: the run stops at that
   * question before anything is written, so asking first would spend a go on
   * a call that then fails. Every draft that can be written still asks.
   */
  static async needsApprovalFor(input: Record<string, unknown>, context?: CommandContext): Promise<boolean> {
    if (!context) return true
    try {
      await fromAccount(input, context)
      return true
    } catch (err) {
      // Only a mailbox that cannot be resolved exempts; anything else still asks.
      return !(err instanceof AccountResolutionError)
    }
  }

  static async formatApproval(
    input: Record<string, unknown>,
    output: OutputHandler,
    context?: CommandContext,
  ): Promise<void> {
    const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '')
    const from = context
      ? await fromAccount(input, context).catch((err) => {
          throw new ApprovalBlocked((err as Error).message)
        })
      : text('account')
    output.log('')
    output.log(colors.bold('Create this Gmail draft? (saved to Drafts, never sent — you send it from Gmail)'))
    output.log('')
    output.log(`  From:    ${from || '(your work account)'}`)
    output.log(`  To:      ${text('to') || '(none yet)'}`)
    if (text('cc')) output.log(`  Cc:      ${text('cc')}`)
    if (text('bcc')) output.log(`  Bcc:     ${text('bcc')}`)
    output.log(`  Subject: ${text('subject') || '(no subject)'}`)
    await showAttachments(input, output, context, from)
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
      return CommandResult.fail(
        'Provide the message text, e.g. sky google:email:draft:new "Hi Jane, ..." -t jane@example.com -s "Atlas kickoff"',
      )
    }

    let to: GmailAddress[]
    let cc: GmailAddress[]
    let bcc: GmailAddress[]
    try {
      to = parseRecipients(args.to)
      cc = parseRecipients(args.cc)
      bcc = parseRecipients(args.bcc)
    } catch (err) {
      return CommandResult.fail((err as Error).message)
    }
    const subject = args.subject?.trim() || undefined

    let client
    try {
      client = await resolveGmailClientForNew({
        secrets,
        requested: args.account,
        // A composed or served call must error on an open choice, not prompt.
        interactive: context.platform === CommandPlatform.Console && context.compositionDepth === 0,
      })
    } catch (err) {
      if (err instanceof AccountResolutionError) return CommandResult.fail(err.message)
      throw err
    }

    let draft: GmailDraft
    let attachments
    try {
      attachments = await draftAttachments(args.attachments, context, client.email)
      context.signal?.throwIfAborted()
      draft = await createDraft(
        client,
        { to, cc, bcc, subject, html: renderEmailHtml(text), attachments },
        { retryTransient: false },
      )
    } catch (err) {
      return CommandResult.error(err as Error, 'Gmail draft creation failed')
    }

    const url = draftUrl(client.email, draft.messageId)
    if (!args.noOpen) open(url).catch(() => undefined)

    const recipients = to.map((a) => a.address).join(', ')
    const report = `Draft saved (not sent) in ${client.email} — ${subject ?? '(no subject)'}${
      recipients ? ` to ${recipients}` : ''
    } — ${url}`
    output.log('')
    output.log(report)
    return CommandResult.success({
      report,
      url,
      draftId: draft.id,
      account: client.email,
      ...(attachments.length && { attachments: attachments.map(attachmentInfo) }),
    })
  }
}
