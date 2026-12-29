import { AsyncLocalStorage } from 'node:async_hooks'
import process from 'node:process'
import { ApprovalBlocked, type FormatApprovalFn } from '#commands/lib/AIChatTool.ts'
import type CommandContext from '#commands/lib/core/CommandContext.ts'
import type { OutputHandler } from '#commands/lib/output/OutputHandler.ts'
import { Flag } from '#commands/mod.ts'
import { digest } from '#lib/computerUse/files.ts'
import { attachmentDescription, attachmentInfo, emailFilePaths, readEmailFiles } from '#lib/google/attachments.ts'
import type { GoogleClient } from '#lib/google/client.ts'
import { getMessageAttachment, type GmailMessage } from '#lib/google/gmail.ts'
import type { MimeAttachment } from '#lib/google/mime.ts'
import { emailFileError } from '#lib/messaging/emailFiles.ts'

export const attachmentsFlag = Flag.stringArray(attachmentDescription + ' Repeat --attachments for each file.')

type Check = { files: { path: string; sha256: string }[]; target?: string }
const approval = new AsyncLocalStorage<{ capture?: Check; expected?: Check }>()

function reviewKey(tool: string, input: Record<string, unknown>) {
  const fields = Object.entries(input)
    .filter(([, v]) => typeof v !== 'string' || v.trim())
    .sort(([a], [b]) => a.localeCompare(b))
  return digest(JSON.stringify([tool, fields]))
}

/** Each chat turn checks the same files again inside the command, without storing bytes in tool history. */
export class GmailDraftFiles {
  private checks = new Map<string, Check>()

  formatter(tool: string, format: FormatApprovalFn | undefined): FormatApprovalFn | undefined {
    if (!format || !tool.startsWith('google_email_draft_')) return format
    return async (input, output, context) => {
      const capture: Check = { files: [] }
      await approval.run({ capture }, () => format(input, output, context))
      if (capture.target) this.checks.set(reviewKey(tool, input), capture)
    }
  }

  run<T>(tool: string, input: Record<string, unknown>, execute: () => Promise<T>) {
    const key = reviewKey(tool, input)
    const expected = this.checks.get(key) ?? { files: [] }
    this.checks.delete(key)
    return approval.run({ expected }, execute)
  }
}

function sources(paths: string[], context?: CommandContext) {
  return emailFilePaths(paths, context?.env.SKY_USER_CWD ?? context?.config.DIR_BASE ?? process.cwd())
}

export async function showAttachments(
  input: Record<string, unknown>,
  output: OutputHandler,
  context: CommandContext | undefined,
  target: string,
  existing?: GmailMessage,
) {
  try {
    const paths = input.attachments ?? []
    if (!Array.isArray(paths) || !paths.every((value) => typeof value === 'string'))
      throw new Error('Pass attachments as a list of file paths.')
    const requested = sources(paths, context)
    const files = await readEmailFiles(requested)
    const kept = existing?.attachments ?? []
    const problem = emailFileError([
      ...kept.map((file) => ({ name: file.filename, size: file.size })),
      ...files.map(attachmentInfo),
    ])
    if (problem) throw new Error(problem)
    const capture = approval.getStore()?.capture
    if (capture && (files.length || existing)) capture.target = target
    for (const file of kept) output.log('  Keep:    ' + file.filename + ' (' + file.size + ' bytes)')
    for (const [index, file] of files.entries()) {
      const { path } = requested[index]!
      output.log('  Attach:  ' + path + ' (' + file.data.byteLength + ' bytes)')
      capture?.files.push({ path, sha256: digest(file.data) })
    }
  } catch (error) {
    throw new ApprovalBlocked((error as Error).message)
  }
}

export async function draftAttachments(paths: string[] = [], context: CommandContext, target: string) {
  const requested = sources(paths, context)
  const expected = approval.getStore()?.expected
  if (
    expected &&
    ((expected.target && expected.target !== target) ||
      expected.files.length !== requested.length ||
      expected.files.some((file, i) => file.path !== requested[i]!.path))
  )
    throw new Error('The Gmail destination, draft or files changed. Review the draft again. Nothing was uploaded.')
  return readEmailFiles(expected?.files ?? requested)
}

/** Gmail replaces the entire MIME message on update. A failed read must leave the original draft intact. */
export async function retainedAttachments(client: GoogleClient, message: GmailMessage) {
  const files: MimeAttachment[] = []
  const problem = emailFileError(message.attachments.map((file) => ({ name: file.filename, size: file.size })))
  if (problem) throw new Error(problem + ' The original draft is unchanged.')
  for (const file of message.attachments) {
    const data = await getMessageAttachment(client, message.id, file).catch(() => {
      throw new Error('Could not keep ' + file.filename + '. Check the file in Gmail. The original draft is unchanged.')
    })
    files.push({ filename: file.filename, contentType: file.contentType, data })
  }
  return files
}
