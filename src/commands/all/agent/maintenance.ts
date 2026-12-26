import {
  Command,
  CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { currentDuty, grant, readDuty, replyToDuty, setDuty } from '#lib/agents/maintenance/duty.ts'
import { operationalIssues } from '#lib/agents/maintenance/health.ts'
import { localSky, proposeSky } from '#lib/agents/maintenance/localSky.ts'
import { readRecovery, recoveryMessage } from '#lib/agents/maintenance/recovery.ts'
import { dutyEvidence } from '#lib/agents/maintenance/review.ts'
import { terminalGuest } from '#lib/agents/terminal/mod.ts'
import { guestRequests } from '#lib/involvement/guest.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'

const params = {
  health: Flag.bool('Show assignment and service issues without running a check or changing permissions.', {
    default: false,
  }),
  enable: Flag.bool(
    'Let Heartbeat investigate failed app updates and repair user-level tools in this VM using the terminal agent.',
    { default: false },
  ),
  disable: Flag.bool('Revoke the guest’s failed update maintenance permission.', { default: false }),
  sky: Flag.string(
    'Manage a private copy of Sky. Choose prepare, activate, deactivate, status, propose or proposals.',
    {
      optional: true,
    },
  ),
  proposal: Flag.string('For --sky propose, JSON with title, problem, change, checks, risks and files.', {
    optional: true,
  }),
  target: Flag.string('Full commit of the failed update awaiting your answer.', { optional: true }),
  reply: Flag.string('Answer the agent’s question and allow a fresh investigation of this update.', { optional: true }),
}
export default class AgentMaintenance extends Command {
  static override description: CommandDescription = {
    name: 'agent:maintenance',
    description: 'Review or authorize this guest’s operational maintenance duty.',
    params,
  }
  async run({ context, args }: CommandArgs<InferParams<typeof params>>): Promise<CommandResult> {
    if (!terminalGuest()) return CommandResult.fail('Maintenance is available only inside a managed Sky agent VM.')
    if ((args.sky === 'propose') !== (args.proposal !== undefined))
      return CommandResult.fail('Use --sky propose with --proposal and the JSON describing the change.')
    const replying = args.reply !== undefined || args.target !== undefined
    if (args.health) {
      if (args.enable || args.disable || args.sky !== undefined || replying)
        return CommandResult.fail('Use --health on its own to read operational status.')
      try {
        const local = context.config.DIR_SKY_LOCAL
        const [issues, recovery] = await Promise.all([operationalIssues(local), readRecovery(local)])
        const message = recoveryMessage(recovery)
        if (message) context.output.log(message)
        if (!issues.length && !message) context.output.log('No active assignment or service issues recorded.')
        for (const issue of issues) context.output.log(issue.message + ' ' + issue.href)
        return CommandResult.success({ issues, ...(message && { recovery }) })
      } catch {
        return CommandResult.fail('Could not read guest health. Check local Sky storage.')
      }
    }
    if ((args.enable && args.disable) || (replying && (args.enable || args.disable)))
      return CommandResult.fail('Choose --enable, --disable or --target with --reply.')
    const install = currentInstallation()
    if (args.sky !== undefined) {
      if (args.enable || args.disable || replying)
        return CommandResult.fail('Use --sky separately from update maintenance.')
      try {
        if (args.sky === 'proposals' || args.sky === 'propose') {
          const local = context.config.DIR_SKY_LOCAL
          const result =
            args.sky === 'proposals'
              ? await guestRequests(local).list()
              : await proposeSky(install, local, JSON.parse(args.proposal!))
          context.output.log(JSON.stringify(result, null, 2))
          return CommandResult.success(result)
        }
        context.output.log(await localSky(install, args.sky))
        return CommandResult.success()
      } catch (error) {
        return CommandResult.fail(error instanceof Error ? error.message : 'Could not manage the local Sky service.')
      }
    }
    if (args.enable || args.disable || replying) {
      if (context.automation) return CommandResult.fail('An automation cannot change its own maintenance permission.')
      if (replying) {
        if (!args.target || !args.reply) return CommandResult.fail('Supply both --target and --reply.')
        try {
          await replyToDuty(install, args.target, args.reply)
        } catch (error) {
          return CommandResult.fail(error instanceof Error ? error.message : 'Could not save your reply.')
        }
      } else await setDuty(install, args.enable)
    }
    const latest = await readDuty(install)
    const access = await grant(install)
    context.output.log('Update maintenance is ' + (access ? 'enabled.' : 'disabled.'))
    if (latest) {
      context.output.log(`${latest.target} · ${latest.phase} · ${latest.summary}`)
      const evidence = dutyEvidence(latest)
      if (evidence) context.output.log(evidence)
      if (latest.phase === 'owner' && access && (await currentDuty(install)))
        context.output.log(
          latest.reply?.access === access
            ? 'Reply saved for the next eligible Heartbeat.'
            : `Answer with sky agent:maintenance --target ${latest.target} --reply "your decision".`,
        )
    }
    return CommandResult.success()
  }
}
