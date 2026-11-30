import { AIChatTool } from '#commands/lib/AIChatTool.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { SlackConnectionError } from './lib/connection.ts'
import { parseThreadTarget, readSlackThread, slackReadTimestamp } from './lib/readThread.ts'
import { SlackApiError } from './lib/slack-api.ts'

const params = {
  thread: Arg.string('Slack message link, Sky Slack message ID, or Slack thread timestamp with channel'),
  channel: Flag.string('Slack channel or DM ID for a bare thread timestamp'),
  workspace: Flag.string('Saved Slack workspace URL or name to use for the read', { short: 'w' }),
  after: Flag.string('Continue a long thread using the after value returned in next'),
}

type Params = InferParams<typeof params>
type Result = Awaited<ReturnType<typeof readSlackThread>>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'slack:read': { params: Params; result: Result }
  }
}

@AIChatTool({ needsApproval: false })
export default class SlackRead extends Command {
  static override description: CommandDescription = {
    name: 'slack:read',
    description:
      'Read a thread live from Slack, including already-read messages and new replies. Use when asked what someone said ' +
      'or for the latest in a known Slack thread. Accepts a Slack message link, a Sky Slack message ID, or a thread ' +
      'timestamp with its channel or DM ID. Returns the opening message and replies in time order with authors and ' +
      'Slack source links. When complete is false, call again with the arguments in next before claiming a full read. ' +
      'This read-only tool uses the connected Slack account and requires no notebook capture.',
    usage: [
      'sky slack:read "https://atlas.slack.com/archives/C0ATLAS0001/p1739447467000123"',
      'sky slack:read message-slack-C0ATLAS0001-1739447467-000123',
      'sky slack:read 1739447467.000123 --channel C0ATLAS0001',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const target = parseThreadTarget(args.thread, args.channel)
    if (!target) {
      return CommandResult.fail(
        'Provide a Slack message link, a Sky Slack message ID, or the thread timestamp and its Slack channel or DM ID.',
      )
    }
    const after = args.after ? slackReadTimestamp(args.after) : undefined
    if (args.after && !after) return CommandResult.fail('Use the after timestamp from the previous Slack read.')

    const { output, signal, systemNow } = context
    try {
      const result = await readSlackThread({
        target,
        workspace: args.workspace?.trim() || undefined,
        after,
        timezone: systemNow.timezone,
        signal,
      })
      output.log(result.link)
      for (const message of result.messages) {
        output.log(`\n${message.time}  ${message.author}\n${message.text}`)
        for (const attachment of message.attachments ?? []) output.log(`  Attached: ${attachment.name}`)
      }
      if (result.next) {
        const { thread, workspace, after } = result.next
        output.log(`\nMore messages. Run sky slack:read ${thread} --workspace ${workspace} --after ${after}`)
      }
      return CommandResult.success(result)
    } catch (error) {
      if (signal?.aborted) return CommandResult.fail('Slack read stopped.')
      return CommandResult.fail(`Could not read Slack thread ${target.channelId} at ${target.ts}. ${readError(error)}`)
    }
  }
}

function readError(error: unknown): string {
  if (error instanceof SlackConnectionError) return error.message
  if (!(error instanceof SlackApiError)) return 'Check your connection in Settings → Connections → Slack.'
  switch (error.code) {
    case 'channel_not_found':
    case 'thread_not_found':
    case 'message_not_found':
      return 'Slack could not find it for the connected account. Check the message link and workspace.'
    case 'not_in_channel':
    case 'access_denied':
    case 'missing_scope':
      return 'The connected account lacks permission to read it. Check the conversation access and Slack history permissions.'
    case 'ratelimited':
      return 'Slack is limiting requests. Try again shortly.'
    case 'invalid_response':
    case 'incomplete_thread':
      return 'Slack returned an incomplete response. Open the thread in Slack to check the conversation.'
    default:
      return error.message
  }
}
