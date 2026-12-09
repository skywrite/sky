import colors from 'picocolors'
import type { AgentSlackLaterItem } from '#commands/all/slack/cli/lib/agent-slack/types.ts'
import { formatSlackTimestamp } from '#commands/all/slack/lib/mod.ts'
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { openSavedFiles } from '#lib/shell/openSavedFiles.ts'
import { notebookTimeAt } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { captureLaterItems, openInSlack } from './lib/capture.ts'
import { resolveLaterConversations } from './lib/conversations.ts'
import {
  backfillMissingMessages,
  fetchSavedItems,
  laterCapturable,
  laterGroupKey,
  laterItemLink,
  renderLaterLabel,
  renderLaterRow,
  resolveRowMentions,
  resolveStaleChannels,
} from './lib/list.ts'
import { parseSelection } from './lib/pick.ts'
import { parseConversationQuery, selectConversations } from './lib/select.ts'

const params = {
  date: Arg.string("Day to fetch (YYYY-MM-DD) — the origin message's notebook day. Defaults to today.", {
    optional: true,
  }),
  savedOn: Flag.bool('Match the day you saved the item instead of the message day', { default: false }),
  channel: Flag.string(
    'Filter by #channel, @person, exact group participants, or conversation ID; supports * (quote patterns)',
    {
      optional: true,
    },
  ),
  sortTime: Flag.bool('One chronological list instead of grouping by conversation', { default: false }),
  capture: Flag.string('Capture specific items by 1-based indexes like "1,3" (use --capture-all for every match)', {
    optional: true,
  }),
  captureAll: Flag.bool('Capture every fetched matching item for the day (still subject to --limit)', {
    default: false,
  }),
  captureBatch: Flag.number('Capture the first N matched items (repeat for the next N)', { short: 'n' }),
  open: Flag.stringOrBool(
    'Open items in Slack: bare --open opens what a capture run lands; --open=3 alone opens the first 3 matched read-only',
    { bareValue: 'landed' },
  ),
  limit: Flag.number('Max saved items to fetch from Slack', { default: 600 }),
}

type Params = InferParams<typeof params>

/** Shell-quote a value for the re-run hint — DM names carry spaces; plain names stay bare. */
const quoteArg = (value: string): string => (/^[\w.-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`)

type DayItem = {
  item: AgentSlackLaterItem
  /** Notebook day of the origin message */
  messageDay: string
  /** Notebook day of the save action */
  savedDay?: string
  timeLabel: string
  link: string
}

type Result = {
  day: string
  fetched: number
  inProgressTotal?: number
  matched: number
  captured: string[]
  completed: number
  /** Links whose saved message is gone from Slack (deleted) — skipped, still in the queue */
  skipped: string[]
  /** Items opened in Slack via --open */
  opened: number
  /** Items still in progress for the day once this run is done */
  remaining: number
  failures: string[]
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'slack:saved:day': { params: Params; result: Result }
  }
}

export default class SlackSavedDayTask extends Command {
  static override description: CommandDescription = {
    name: 'slack:saved:day',
    description: "Fetch items from Slack's Saved section for one day, and optionally capture them.",
    descriptionLong: [
      "Lists the items in Slack's Saved section whose origin message",
      'falls on the given notebook day (--saved-on matches the day you saved',
      'them instead), grouped by conversation — channels first, then people,',
      'alphabetical, each under its own header; --sort-time flattens back to',
      'one chronological list. Numbering follows the printed order either way,',
      'so --capture indexes always mean what you see. --channel narrows the',
      'day by conversation: #name matches only channels; @person matches only',
      'one-to-one DMs; comma-separated names match exactly those other group',
      'participants, in any order. People match display names, full names, or',
      'handles. Bare names search all types; IDs and raw group slugs also work.',
      'Ambiguous exact names require a prefix or ID. Matching ignores case and',
      'surrounding spaces; * allows partial names and multiple conversations.',
      'Counts and ambiguity checks cover fetched items. Quote patterns, e.g.',
      "--channel '#atlas-*', so the shell passes them through. The capture and",
      'open flags act on that scoped list. Clickable links and --open use the',
      'app.slack.com browser client, skipping the "open the app" page; piped',
      'output keeps workspace permalinks. Listing is read-only.',
      '',
      'With --capture-all or --capture, each picked item runs through slack:follow:message: live',
      'threads are captured AND followed for new replies; threads quiet past',
      'the follow expiry window archive without a follow. A thread captured',
      'before gets only its new replies, and an archived one that has come',
      'back to life is followed again. Summary, auto-tags, and auto-rel apply',
      'either way, the item is then marked complete in Slack — the Saved section',
      'stays the ledger of what remains — and captured files open according to',
      'your Open saved items setting (the browser by default, on the message page).',
      '--capture-all captures every available item matching the day and channel',
      'filters in this fetch; --limit controls the fetch size (default 600).',
      '',
      '--capture-batch N takes only the first N matched items and reports what',
      'is left. Completed items drop off the list, so the same command run again',
      'takes the next N — capture a batch, check its tags, run it again.',
      '',
      'Bare --open on a capture run also opens each item the run lands in',
      'Slack — captured threads and already-captured skips alike, since those',
      'are the ones most likely still waiting on a reply. --open=N alone opens',
      'the first N matched read-only: nothing completes, so the items keep',
      'their Saved badge in Slack.',
    ],
    usage: [
      'sky slack:saved:day',
      'sky slack:saved:day --capture-all',
      'sky slack:saved:day --channel atlas --capture-all',
      "sky slack:saved:day --channel '#atlas-*' --capture-all",
      'sky slack:saved:day --sort-time',
      'sky slack:saved:day 2026-06-03 --capture-batch 10',
      'sky slack:saved:day 2026-06-03 --capture 1,3 --open',
      'sky slack:saved:day 2026-06-03 --open=3',
      'sky slack:saved:day 2026-06-03 --saved-on',
    ],
    params,
  }

  async run({ args, context, tasks }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output, systemNow } = context

    let day: PlainDate
    try {
      day = new PlainDate(args.date ?? context.notebookNow.date)
    } catch {
      return CommandResult.fail(`Invalid date: ${args.date} (use YYYY-MM-DD)`)
    }
    const dayStr = day.toString()

    const query = args.channel === undefined ? undefined : parseConversationQuery(args.channel)
    if (args.channel !== undefined && !query) {
      return CommandResult.fail(
        `Invalid --channel: ${args.channel} (use #channel, @person, group participants, or an ID)`,
      )
    }
    const channelQuery = query?.text

    if (args.captureAll && (args.capture !== undefined || args.captureBatch !== undefined)) {
      return CommandResult.fail('Use only one of --capture-all, --capture, or --capture-batch')
    }
    // These name what to capture — pick one rather than guess a precedence.
    if (args.capture !== undefined && args.captureBatch !== undefined) {
      return CommandResult.fail('Use --capture or --capture-batch, not both')
    }
    if (args.captureBatch !== undefined && (!Number.isInteger(args.captureBatch) || args.captureBatch < 1)) {
      return CommandResult.fail(
        `Invalid --capture-batch: ${args.captureBatch} (use a whole number of items, 1 or more)`,
      )
    }
    // --open wears two hats: bare with a capture run (open what lands), or
    // --open=N alone (open the first N read-only — they keep their Saved badge)
    // Preserve the previous day-command spelling as a compatibility alias.
    const captureAll = args.captureAll || args.capture?.trim().toLowerCase() === 'all'
    const capturing = captureAll || args.capture !== undefined || args.captureBatch !== undefined
    const openBare = args.open === 'landed'
    let openCount: number | undefined
    if (args.open !== undefined && !openBare) {
      openCount = Number(args.open)
      if (!Number.isInteger(openCount) || openCount < 1) {
        return CommandResult.fail(`Invalid --open: ${args.open} (bare --open with a capture run, or --open=N alone)`)
      }
      if (capturing) {
        return CommandResult.fail('With a capture run, --open takes no count — bare --open opens what the run lands')
      }
    }
    if (openBare && !capturing) {
      return CommandResult.fail('Bare --open needs a capture run — use --open=N to open the first N without capturing')
    }

    if (!context.config.SLACK_WORKSPACE) {
      return CommandResult.fail(
        'No slack.workspace configured — permalinks need it. Set it via sky init or config.jsonc.',
      )
    }
    const workspace = context.config.SLACK_WORKSPACE.replace(/\/$/, '')

    const fetched = await fetchSavedItems('saved', args.limit)
    if ('error' in fetched) return CommandResult.fail(fetched.error)
    const { list } = fetched
    // Slack counts the Saved section on its own since Later split; older CLIs report only the whole pile
    const savedTotal = list.counts.saved ?? list.counts.in_progress

    // Notebook-day per item, via the same conversion slack:new uses to file
    // captures — so the listed day and the captured day can never disagree
    const dayItems: DayItem[] = []
    for (const item of list.items) {
      const timeLabel = formatSlackTimestamp(item.ts, systemNow.timezone)
      const messageDay = (await notebookTimeAt(timeLabel)).plainDate.toString()
      let savedDay: string | undefined
      if (item.date_saved) {
        const savedLabel = formatSlackTimestamp(String(item.date_saved), systemNow.timezone)
        savedDay = (await notebookTimeAt(savedLabel)).plainDate.toString()
      }
      const link = laterItemLink(workspace, item)
      dayItems.push({ item, messageDay, savedDay, timeLabel, link })
    }

    const onDay = dayItems
      .filter((d) => (args.savedOn ? d.savedDay === dayStr : d.messageDay === dayStr))
      .sort((a, b) => (a.item.ts < b.item.ts ? -1 : 1))
    const conversations = await resolveLaterConversations(
      onDay.map((row) => row.item),
      workspace,
    )
    const selection = selectConversations(conversations, query)
    if (selection.error) return CommandResult.fail(selection.error)
    const matched = onDay.filter((row) => selection.ids.has(row.item.channel_id))

    output.log(
      `Saved items for ${dayStr} (${args.savedOn ? 'saved that day' : 'message day'}` +
        (channelQuery === undefined ? '' : `, only ${channelQuery}`) +
        `): ${colors.bold(String(matched.length))} matched of ${list.items.length} fetched` +
        (savedTotal !== undefined ? colors.dim(` (${savedTotal} in Saved total)`) : ''),
    )
    for (const line of selection.lines) output.log(line)
    const stale = resolveStaleChannels(list.items)
    await backfillMissingMessages(matched)
    await resolveRowMentions(matched, workspace)

    // Default order groups by conversation (channels first, then people,
    // alphabetical; time within each) — one context switch per conversation,
    // and batch captures eat the queue a conversation at a time. Indexes are
    // assigned after the sort, so --capture picks exactly what's printed.
    if (!args.sortTime) {
      const keys = new Map<string, string>()
      for (const d of matched) {
        if (!keys.has(d.item.channel_id)) {
          keys.set(d.item.channel_id, laterGroupKey(d.item, undefined, conversations.get(d.item.channel_id)))
        }
      }
      matched.sort((a, b) => {
        const keyA = keys.get(a.item.channel_id) ?? ''
        const keyB = keys.get(b.item.channel_id) ?? ''
        if (keyA !== keyB) return keyA < keyB ? -1 : 1
        return a.item.ts < b.item.ts ? -1 : 1
      })
    }

    let headerGroup: string | undefined
    for (const [index, d] of matched.entries()) {
      if (!args.sortTime && d.item.channel_id !== headerGroup) {
        headerGroup = d.item.channel_id
        output.log('')
        output.log(`  ${renderLaterLabel(d.item, { stale, conversations })}`)
      }
      const rowContext = args.sortTime
        ? { stale, conversations }
        : { stale, conversations, omitLabel: true, indent: '    ' }
      for (const line of renderLaterRow({ ...d, timeLabel: d.timeLabel.slice(11) }, index, rowContext)) {
        output.log(line)
      }
    }

    // Read-only triage: open the first N matched in Slack, capture nothing —
    // items stay saved, so Slack's Saved badge still marks them
    if (openCount !== undefined) {
      const toOpen = matched
        .filter((d) => laterCapturable(d.item))
        .slice(0, openCount)
        .map((d) => ({ ...d, timeLabel: d.timeLabel.slice(11) }))
      await openInSlack(toOpen, output, { conversations })
      return CommandResult.success({
        day: dayStr,
        fetched: list.items.length,
        inProgressTotal: savedTotal,
        matched: matched.length,
        captured: [],
        completed: 0,
        skipped: [],
        opened: toOpen.length,
        remaining: matched.length,
        failures: [],
      })
    }

    if (matched.length === 0 || !capturing) {
      if (matched.length > 0) {
        const scope = channelQuery === undefined ? '' : ` --channel ${quoteArg(channelQuery)}`
        output.log('')
        output.log(
          colors.dim(
            `Re-run with: sky slack:saved:day ${dayStr}${scope} --capture-batch 10   (or --capture-all, --capture 1,3)`,
          ),
        )
      }
      return CommandResult.success({
        day: dayStr,
        fetched: list.items.length,
        inProgressTotal: savedTotal,
        matched: matched.length,
        captured: [],
        completed: 0,
        skipped: [],
        opened: 0,
        remaining: matched.length,
        failures: [],
      })
    }

    let picked: DayItem[]
    if (args.capture !== undefined && !captureAll) {
      const selection = parseSelection(args.capture, matched.length)
      if (!selection || selection === 'all') {
        return CommandResult.fail(
          `Invalid --capture: ${args.capture} (use indexes 1-${matched.length} or --capture-all)`,
        )
      }
      picked = selection.map((i) => matched[i])
    } else {
      // Dead-id items would only fail the fetch — bulk captures skip them (explicit
      // --capture indexes stay verbatim: the listing marks those rows stale)
      const capturable = matched.filter((d) => laterCapturable(d.item))
      picked = captureAll ? capturable : capturable.slice(0, args.captureBatch)
      if (capturable.length < matched.length) {
        output.log('')
        output.log(
          colors.dim(
            `Skipping ${matched.length - capturable.length} unreachable (stale channel id) — complete those in Slack directly`,
          ),
        )
      }
      if (picked.length < capturable.length) {
        output.log('')
        output.log(`Capturing the first ${picked.length} of ${capturable.length} capturable`)
      }
    }

    const outcome = await captureLaterItems(
      picked.map((d) => ({ ...d, timeLabel: d.timeLabel.slice(11) })),
      { tasks, output },
    )

    // Completed items leave the in-progress list, so what's left is what the
    // next run of this same command will pick up
    const remaining = matched.length - outcome.completed

    output.log('')
    output.log(`Captured ${outcome.captured.length}/${picked.length}; completed in Slack: ${outcome.completed}`)
    for (const failure of outcome.failures) output.log(colors.red(`  ! ${failure}`))
    for (const link of outcome.skipped) output.log(colors.dim(`  – ${link}: not found in Slack (deleted) — skipped`))
    if (remaining > 0) {
      const next =
        args.captureBatch === undefined ? '' : ` — re-run for the next ${Math.min(args.captureBatch, remaining)}`
      output.log(colors.dim(`${remaining} left for ${dayStr}${next}`))
    }

    if (outcome.openTargets.length > 0) {
      const filesToOpen =
        outcome.captured.length === outcome.openTargets.length ? outcome.captured : outcome.openTargets
      try {
        await openSavedFiles(filesToOpen, {
          baseDir: context.config.DIR_BASE,
          port: context.config.PORT_SERVER,
        })
      } catch (err) {
        output.log(colors.dim(`  Warning: could not open captured files (${(err as Error).message})`))
      }
    }
    // Slack last, so the user lands there ready to respond
    if (openBare) await openInSlack(outcome.openRows, output, { conversations })

    return CommandResult.success({
      day: dayStr,
      fetched: list.items.length,
      inProgressTotal: savedTotal,
      matched: matched.length,
      captured: outcome.captured,
      completed: outcome.completed,
      skipped: outcome.skipped,
      opened: openBare ? outcome.openRows.length : 0,
      remaining,
      failures: outcome.failures,
    })
  }
}
