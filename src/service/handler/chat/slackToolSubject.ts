import { conversationSubject, type SlackConversationResult } from '#commands/all/slack/read/lib/common.ts'
import { parseSlackFileTarget } from '#commands/all/slack/read/lib/slackImages.ts'
import { parseChannelInput, parseDmInput, parseThreadTarget } from '#commands/all/slack/read/lib/targets.ts'
import { callSubject, imageSubject } from './callSubject.ts'
import type { ToolRun } from './mod.ts'

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function* messages(result: SlackConversationResult) {
  if (!Array.isArray(result.messages)) return
  for (const root of result.messages) {
    yield root
    if (Array.isArray(root?.replies)) yield* root.replies
  }
}

/** Name a batch after its first image, even when the downloads finish out of order. */
export function resolvedSubject(run: ToolRun, name: string): string | undefined {
  const images = (run.input as { images?: unknown } | undefined)?.images
  return callSubject(run.tool === 'read_image' && Array.isArray(images) ? imageSubject(name, images.length) : name)
}

/** Also works for older chats which saved the result before live names were available. */
export function slackResultSubject(run: ToolRun): string | undefined {
  if (run.tool === 'slack_read_channel' || run.tool === 'slack_read_dm') {
    const result = run.output as SlackConversationResult | undefined
    if (!result) return
    if (text(result.channelName)) return callSubject(conversationSubject(result))
    // A DM opened by user ID may have no conversation label. Only that exact author can name it.
    if (run.tool === 'slack_read_dm') {
      const target = parseDmInput(text((run.input as { dm?: unknown } | undefined)?.dm) ?? '')
      if (target?.kind === 'userId') {
        for (const row of messages(result))
          if (row?.userId === target.userId && text(row.author)) return callSubject(row.author)
      }
    }
  }
  if (run.tool === 'read_file' || run.tool === 'read_image') {
    type File = { slack?: { name?: string } }
    const result = run.output as (File & { images?: File[] }) | undefined
    const file = run.tool === 'read_file' ? result : result?.images?.[0]
    const name = text(file?.slack?.name)
    if (name) return resolvedSubject(run, name)
  }
}

/** Only consult the current chat. Never fetch a resource just to label a tool. */
export function slackInputSubject(run: ToolRun, runs: readonly ToolRun[]): string | undefined {
  const input = run.input as Record<string, unknown> | undefined
  if (!input) return
  let workspace = text(input.workspace)
  let channelId: string | undefined
  let fileId: string | undefined
  if (run.tool === 'slack_read_channel' || run.tool === 'slack_read_dm') {
    const channel = run.tool === 'slack_read_channel'
    const value = text(channel ? input.channel : input.dm)
    if (!value) return
    const target = channel ? parseChannelInput(value) : parseDmInput(value)
    if (target?.kind === 'name') return callSubject(`#${target.name}`)
    if (target?.kind === 'self') return 'Self-DM'
    if (target?.kind !== 'id') return callSubject(value)
    workspace ??= target.workspace
    channelId = target.channelId
  } else if (run.tool === 'slack_read_thread') {
    const target = parseThreadTarget(text(input.thread) ?? '', text(input.channel))
    if (!target) return
    workspace ??= target.workspace
    channelId = target.channelId
  } else if (run.tool === 'read_image' || run.tool === 'read_file') {
    const file = run.tool === 'read_file' ? input : Array.isArray(input.images) ? input.images[0] : undefined
    const slackFile = text(file?.slackFile)
    const path = text(file?.path)
    if (!slackFile && !path?.startsWith('https://')) return
    const target = parseSlackFileTarget({ slackFile, path })
    if (!target?.fileId) return
    workspace = text(file?.workspace) ?? target.linkWorkspace
    fileId = target.fileId
  } else return

  // Match the workspace in the ready-to-use Slack reference, never just an ID across workspaces.
  if (!workspace) return channelId
  for (let i = runs.length - 1; i >= 0; i--) {
    const previous = runs[i]!
    if (previous.status !== 'success' || !previous.tool.startsWith('slack_read_')) continue
    const result = previous.output as SlackConversationResult | undefined
    if (result?.workspace !== workspace) continue
    if (channelId && result.channelId === channelId) {
      const name = slackResultSubject(previous)
      if (name) return name
    }
    if (!fileId) continue
    for (const message of messages(result)) {
      if (!Array.isArray(message?.attachments)) continue
      const file = message.attachments.find(
        (item) =>
          item?.id === fileId || item?.read_image?.slackFile === fileId || item?.read_file?.slackFile === fileId,
      )
      const name = text(file?.name) ?? text(file?.title)
      if (name) return resolvedSubject(run, name)
    }
  }
  return channelId
}
