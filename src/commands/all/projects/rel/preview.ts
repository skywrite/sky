import {
  Arg,
  Command,
  type CommandArgs,
  type CommandDescription,
  CommandResult,
  Flag,
  type InferParams,
} from '#commands/mod.ts'
import { readProjectActivity } from '#lib/notebook/enrich/projectActivity.ts'
import { parseActivityTime, ProjectHistory, type HistoryIssue } from '#lib/notebook/enrich/projectHistory.ts'
import { previewProjectRel, type ProjectPreview } from '#lib/notebook/enrich/projectRel.ts'
import { normalizeEntityName } from '#lib/notebook/enrich/resolve.ts'

const params = {
  file: Arg.string('Activity Markdown file, absolute or relative to the notebook', { optional: true }),
  at: Flag.string('List eligible projects on YYYY-MM-DD or at "YYYY-MM-DD HH:MM" without a file', { optional: true }),
  offline: Flag.bool('Check eligibility and existing links locally without calling AI', { default: false }),
  gaps: Flag.bool('List missing or conflicting project history and overview information', { default: false }),
}

type Params = InferParams<typeof params>
type Result = ProjectPreview & { issues: readonly HistoryIssue[] }

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'projects:rel:preview': { params: Params; result: Result }
  }
}

export default class ProjectsRelPreview extends Command {
  static override description: CommandDescription = {
    name: 'projects:rel:preview',
    description: 'Compare saved project links with evidence from one activity, without changing the notebook.',
    descriptionLong: [
      'With a file, Opus reviews the activity against projects open when it happened. Use --offline to skip AI.',
      'Without a file, list eligible projects locally. A date without a time requires a full day of coverage.',
    ],
    usage: [
      'sky projects:rel:preview --at "2031-03-16 14:00" --gaps',
      'sky projects:rel:preview time/2031/W11/03-16/actions/meetings/14-00_Review.md',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { config, output } = context
    if (args.file && args.at) return CommandResult.fail('Use --at alone. A saved activity uses its own date and time.')
    const now = () => {
      try {
        return context.notebookNow.plainDateTime
      } catch {
        return context.systemNow.plainDateTime
      }
    }
    try {
      const activity = args.file
        ? await readProjectActivity(config, args.file)
        : { at: args.at ? parseActivityTime(args.at) : now(), body: '' }
      const history = await ProjectHistory.load(config)
      const result = await previewProjectRel(history, activity, { offline: !args.file || args.offline })
      output.log('Eligible projects at ' + result.at + ' (' + result.eligible.length + ')')
      for (const ref of result.eligible) output.log('  ' + ref)
      const saved = new Set(result.existing.map((link) => normalizeEntityName(link.ref)))
      const proposed = new Set(result.proposed?.map((link) => normalizeEntityName(link.ref)))
      for (const link of result.proposed ?? []) {
        const label = saved.has(normalizeEntityName(link.ref)) ? 'Already linked' : 'Suggested'
        output.log(label + ' · ' + link.ref + ' — ' + link.reason)
        output.log('  “' + link.quote + '”')
      }
      if (result.proposed?.length === 0) output.log('No supported project links found.')
      for (const link of result.existing) {
        if (proposed.has(normalizeEntityName(link.ref))) continue
        const label = result.ineligible.includes(link)
          ? 'Outside verified history'
          : result.proposed
            ? 'Existing only'
            : 'Saved'
        output.log(label + ' · ' + link.ref + (link.reason ? ' — ' + link.reason : ''))
      }
      if (result.rejected) output.log('Skipped invalid or duplicate suggestions (' + result.rejected + ').')
      if (args.gaps) {
        for (const { ref, message } of history.issues) output.log(ref + ' — ' + message)
      } else if (history.issues.length) {
        output.log('Project data issues (' + history.issues.length + '). Use --gaps to inspect them.')
      }
      return CommandResult.success({ ...result, issues: history.issues })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const retry = args.file && !args.offline ? ' Use --offline to check eligibility locally.' : ''
      return CommandResult.fail('Could not preview ' + (args.file || args.at || 'projects') + '. ' + detail + retry)
    }
  }
}
