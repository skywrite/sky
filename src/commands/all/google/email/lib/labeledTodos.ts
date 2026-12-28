import type CommandContext from '#commands/lib/core/CommandContext.ts'
import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import { accountCategory, ensureLabel, getThread, listThreads, modifyThread } from '#lib/google/mod.ts'
import type { GoogleClient } from '#lib/google/mod.ts'
import { fileTaskItems } from '#lib/nbfs/fileTaskItems.ts'
import { commandPlanningDate } from '#lib/nbfs/taskDestination.ts'
import type { GoogleAccountCategory } from '#shared/config/types.ts'
import { logger } from '#shared/log.ts'
import { loadOwnerNames } from '#shared/models/AboutMe/loadOwnerNames.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { loadParticipantNames } from './participants.ts'
import { createTodoWriter } from './todoWording.ts'
import type { TodoWriter } from './todoWording.ts'

const log = logger('email')

/** Put one mailbox's labeled emails on a day's lists, then take the labels off. Returns what went wrong. */
export async function addLabeledEmails(opts: {
  client: GoogleClient
  /** The side of the day this mailbox's to-dos go on */
  category: GoogleAccountCategory
  config: Parameters<typeof fileTaskItems>[0]
  day: PlainDate
  write: TodoWriter
  output: { log: (message: string) => void }
}): Promise<string[]> {
  const { client, category, config, day, write, output } = opts
  // Beside Sky/Follow, not under it: Follow saves a thread and watches it for replies, and a to-do needs neither.
  const labels = [
    { label: 'Sky/Todo', list: `${category} Todos` },
    { label: 'Sky/Reminder', list: 'Reminders' },
  ]
  const problems: string[] = []
  for (const { label, list } of labels) {
    try {
      const { id: labelId } = await ensureLabel(client, label)
      for (const { id } of await listThreads(client, { labelIds: [labelId] })) {
        try {
          const thread = await getThread(client, id, { format: 'full' })
          // Gmail labels the messages a thread has at that moment, so the newest one wearing it is what the owner read.
          const marked = thread.findLast(({ labelIds }) => labelIds.includes(labelId)) ?? thread.at(-1)
          if (!marked) throw new Error('Gmail returned a thread without messages')
          const line = await write({ mailbox: client.email, marked, thread })
          const item = `[${line.replace(/[\\`*_[\]<>~]/g, '\\$&')}](${gmailThreadUrl(client.email, id)})`
          await fileTaskItems(config, day, day, list, [item])
          // Last, so an email that could not be saved keeps its label and is tried again at the next check.
          await modifyThread(client, id, { removeLabelIds: [labelId] })
          output.log(`  ${day.ymd} ${list}: ${item}`)
        } catch (error) {
          problems.push(`${client.email}, ${label}: ${(error as Error).message}`)
        }
      }
    } catch (error) {
      problems.push(`${client.email}, ${label}: ${(error as Error).message}`)
    }
  }
  return problems
}

/**
 * What the follow sync runs for each mailbox, so these labels need no check of their own.
 * A problem with Gmail, the model or the notebook never stops the sync. It is logged, because the service keeps no
 * command output.
 */
export async function addLabeledEmailsToday(
  client: GoogleClient,
  context: Pick<CommandContext, 'config' | 'output' | 'notebookNow' | 'systemNow'>,
): Promise<void> {
  const { config, output, systemNow: now } = context
  const write = createTodoWriter({
    now,
    ownerNames: () => loadOwnerNames(config.FILE_ABOUT_ME),
    peopleNames: loadParticipantNames,
  })
  const category = accountCategory(client.email)
  const day = commandPlanningDate(context)
  for (const message of await addLabeledEmails({ client, category, config, day, write, output })) {
    output.log(`  Could not finish ${message}`)
    log.error('Labeled emails: {message}', { event: 'email-todos-failed', message })
  }
}
