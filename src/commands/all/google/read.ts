/**
 * google:read — one page of a Google Doc (markdown), Sheet (csv, first
 * tab) or Slides (text), by URL or file id. The read half of Google
 * Workspace in ai:chat: auto-approved and sub-agent-free, so "what does
 * the doc say" costs one tool call — google:agent stays the door for
 * edits and new files.
 */

import { AIChatTool } from '#commands/lib/AIChatTool.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { AccountResolutionError, GoogleApiError, getFile, resolveFileRef, workspaceKind } from '#lib/google/mod.ts'
import type { WorkspaceKind } from '#lib/google/mod.ts'
import { CommentPageError, readComments, type CommentPage } from './lib/readComments.ts'
import { readWorkspaceFile } from './lib/readWorkspaceFile.ts'
import { accountSwitchNote, findOwningGoogleClient } from './lib/resolveClient.ts'

const params = {
  target: Arg.string('Google Docs/Sheets/Slides/Drive URL (native or an uploaded Office file), or a bare file id'),
  account: Flag.string(
    'Google account to try first (email or unique part of it); left out, Sky finds the connected account that can open the file',
    { short: 'a' },
  ),
  tabId: Flag.string('Docs only: read a single tab by its tabId (a whole-file read lists them), as plain text'),
  comments: Flag.bool(
    'Read the file-wide Drive discussion, including resolved threads, instead of exporting its content',
  ),
  pageToken: Flag.string('Drive page token from a comment result’s next position'),
  offset: Flag.number('Continuation offset returned by the previous content or comment page'),
  version: Flag.string('Version returned with an offset for a document or comment page'),
}

type Params = InferParams<typeof params>

type ReadTab = { tabId?: string; title?: string }
type ContentResult = {
  account: string
  /** The readable file — the native twin's id when the target is an uploaded Office file. */
  id: string
  name: string
  kind: WorkspaceKind
  url?: string
  content: string
  version?: string
  /** Docs with several tabs: the tab map (a whole-file read covers all of them). */
  tabs?: ReadTab[]
  /** Set when a single tab was read. */
  tab?: ReadTab
  note?: string
  /** External files this read concerned — the chat host records them on the transcript. */
  files: Array<{ title: string; url: string }>
}
type CommentResult = Pick<ContentResult, 'account' | 'id' | 'name' | 'url' | 'note' | 'files'> &
  CommentPage & { kind?: WorkspaceKind }
type Result = ContentResult | CommentResult

function formatCommentPage(name: string, page: CommentPage): string {
  const lines = [`${name} — ${page.comments.length} comment thread(s), ${page.repliesReturned} replies on this page`]
  for (const thread of page.comments) {
    if ('content' in thread) {
      lines.push(`\n${thread.id} (${thread.resolved ? 'resolved' : 'open'}) — ${thread.author} ${thread.created ?? ''}`)
      if (thread.quoted) lines.push(`Quoted passage: ${thread.quoted}`)
      lines.push(thread.content)
    } else {
      lines.push(`\n${thread.id} (continued)`)
    }
    for (const reply of thread.replies ?? []) {
      const action = reply.action ? ` [${reply.action}]` : ''
      lines.push(
        `  ${reply.author} ${reply.created ?? ''}${action}${reply.deleted ? ' [deleted]' : ''}  ${reply.content ?? ''}`,
      )
    }
  }
  if (page.next) {
    const { pageToken, offset, version } = page.next
    const flags = ['--comments']
    if (pageToken) flags.push(`--page-token ${pageToken}`)
    if (offset) flags.push(`--offset ${offset} --version ${version}`)
    lines.push(`Continue on the same file and account with ${flags.join(' ')}`)
  }
  return lines.join('\n')
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'google:read': { params: Params; result: Result }
  }
}

@AIChatTool({ needsApproval: false })
export default class GoogleReadTask extends Command {
  static override description: CommandDescription = {
    name: 'google:read',
    description:
      'Read a Google Doc (markdown), Sheet (csv, first tab) or Slides (text) by URL or file id. ' +
      'For comments, feedback or replies, set comments=true. This reads open and resolved threads on the exact Drive file, ' +
      'including reply text, authors, timestamps and resolve/reopen actions. Repeat with the same target, account, comments=true ' +
      'and the fields in next until complete. Long document bodies ' +
      'return 40k chars per call — when the content ends with a [Truncated …] marker, call again with the ' +
      'offset and version it names. A Doc with several tabs exports ALL of them, each opening with its tab title as a ' +
      '# heading, plus a tabs list mapping titles to tabIds; pass tabId to read one tab as plain text. An ' +
      'uploaded Office file’s body is read through its native Google twin. The file is read from whichever connected account can open it; `account` in the result says ' +
      'which. Reads only; to edit or create files, use google:agent.',
    usage: [
      'sky google:read <url-or-file-id>',
      'sky google:read <url> --offset 40000 --version 42',
      'sky google:read <doc-url> --tab-id t.abc123',
      'sky google:read <url> --comments',
      'sky google:read <url> -a work',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output, secrets } = context

    if (!args.target) {
      return CommandResult.fail('Provide a Google file URL or id')
    }
    const parsed = resolveFileRef(args.target)
    if (!parsed) {
      return CommandResult.fail(`Not a Google file URL or id: ${args.target}`)
    }
    if (args.pageToken && !args.comments) return CommandResult.fail('Use --comments with a comment page token.')
    if (args.comments && args.tabId) {
      return CommandResult.fail('Drive comments cover the whole file. Omit --tab-id to read its discussion.')
    }

    // A URL copied from a specific tab reads that tab; an explicit tabId wins.
    const tabId = args.tabId ?? parsed.tabId

    // Drive answers 404 both for "gone" and "wrong account", so the file is
    // read from whichever connected account can open it.
    const lookup = { secrets, requested: args.account, what: `The file ${parsed.fileId}` }
    let found
    try {
      if (args.comments) {
        const discussion = await findOwningGoogleClient({
          ...lookup,
          attempt: async (client) => {
            const file = await getFile(client, parsed.fileId)
            const { pageToken, offset, version } = args
            const page = await readComments(client, file.id, { pageToken, offset, version })
            return { file, page }
          },
        })
        const { file, page } = discussion.value
        output.log(formatCommentPage(file.name, page))
        return CommandResult.success({
          ...page,
          account: discussion.client.email,
          id: file.id,
          name: file.name,
          kind: workspaceKind(file.mimeType),
          url: file.webViewLink,
          note: accountSwitchNote(discussion),
          files: file.webViewLink ? [{ title: file.name, url: file.webViewLink }] : [],
        })
      }
      found = await findOwningGoogleClient({
        ...lookup,
        attempt: (client) =>
          readWorkspaceFile(client, { fileId: parsed.fileId, tabId, offset: args.offset, version: args.version }),
      })
    } catch (err) {
      if (err instanceof AccountResolutionError || err instanceof CommentPageError)
        return CommandResult.fail(err.message)
      if (err instanceof GoogleApiError) {
        return CommandResult.fail(`Google API error reading ${parsed.fileId}: ${err.message}`)
      }
      throw err
    }
    const { client, value: outcome } = found
    if (!outcome.ok) return CommandResult.fail(outcome.message)

    const { read } = outcome
    const notes: string[] = []
    const switched = accountSwitchNote(found)
    if (switched) notes.push(switched)
    if (read.convertedFrom) {
      notes.push(
        `"${read.convertedFrom.name}" is an uploaded file Drive stores as-is; this content is its native Google ${read.kind} twin "${read.file.name}" (${read.twinCreated ? 'converted just now' : 'converted earlier, reused'}). Use id ${read.file.id} for native Workspace operations and ${read.convertedFrom.id} for the original file's discussion.`,
      )
    }
    if (read.tabs) {
      notes.push(
        `This doc has ${read.tabs.length} tabs — the export includes all of them, each opening with its tab title as a # heading. Tab-targeted reads and edits need the tabIds listed.`,
      )
    }

    const files: Array<{ title: string; url: string }> = []
    const requested = read.convertedFrom ?? read.file
    if (requested.webViewLink) files.push({ title: requested.name, url: requested.webViewLink })
    if (read.convertedFrom && read.twinCreated && read.file.webViewLink) {
      files.push({ title: read.file.name, url: read.file.webViewLink })
    }

    output.log(read.content)

    return CommandResult.success({
      account: client.email,
      id: read.file.id,
      name: read.file.name,
      kind: read.kind,
      url: read.file.webViewLink,
      content: read.content,
      version: read.version,
      tabs: read.tabs?.map((t) => ({ tabId: t.tabId, title: t.title })),
      tab: read.tab,
      note: notes.length > 0 ? notes.join(' ') : undefined,
      files,
    })
  }
}
