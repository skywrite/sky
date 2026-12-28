import { generateText } from 'ai'
import { cleanReminderText } from '#commands/all/slack/todos/lib/reminderText.ts'
import type { GmailMessage } from '#lib/google/mod.ts'
import { aiModelForTask, type ResolvedModel } from '#shared/ai/models.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { Instant, type ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { weekdayName } from '#universal/dates/whenLabel/mod.ts'
import { messageParticipants, type ParticipantNames } from './participants.ts'
import { readThreadContent } from './readThreadContent.ts'

const PROMPT = new URL('../prompts/email-todo.prompt.md', import.meta.url).pathname
const PATIENCE_MS = 120_000

export interface LabeledEmail {
  /** The address of the mailbox it was labeled in */
  mailbox: string
  /** The message the label was put on */
  marked: GmailMessage
  /** Its whole thread, oldest first */
  thread: GmailMessage[]
}

/** One plain line for the list. Rejects when the model has none to offer. */
export type TodoWriter = (email: LabeledEmail) => Promise<string>

export interface TodoReader {
  now: ZonedDateTime
  /** The owner's full and first name, when about.md gives them */
  ownerNames: () => Promise<string[]>
  /** Names the notebook knows people by */
  peopleNames: () => Promise<ParticipantNames>
}

function evidence(
  { mailbox, marked, thread }: LabeledEmail,
  now: ZonedDateTime,
  owner: string[],
  names: ParticipantNames,
) {
  const stamp = (local: string) => `${weekdayName(local.slice(0, 10))}, ${local.slice(0, 16).replace('T', ' ')}`
  const headers = (message: GmailMessage) => {
    const people = messageParticipants(message, names)
    const local =
      message.date &&
      Instant.fromEpochMilliseconds(Number(message.date)).toZonedDateTimeISO(now.timezone).toPlainDateTime().toString()
    return {
      ...people,
      // Gmail marks what the owner sent, from any of their addresses.
      from: message.labelIds.includes('SENT') ? 'the reader' : people.from,
      sent: local && stamp(local),
    }
  }
  const read = (messages: GmailMessage[]) =>
    readThreadContent(messages).messages.map(({ id, text }) => ({
      ...headers(messages.find((message) => message.id === id)!),
      text,
    }))
  const at = thread.indexOf(marked)
  return {
    now: stamp(`${now.date} ${now.time}`),
    reader: { names: owner, email: mailbox },
    labeledEmail: {
      ...headers(marked),
      subject: marked.subject,
      text: readThreadContent([marked], { message: marked.id }).messages[0]?.text,
      attachments: marked.attachments.map(({ filename }) => filename),
    },
    before: read(thread.slice(0, at)),
    after: read(thread.slice(at + 1)),
  }
}

export function createTodoWriter(
  { now, ownerNames, peopleNames }: TodoReader,
  model: () => ResolvedModel = () => aiModelForTask('email-todos'),
): TodoWriter {
  // Loaded for the first email only: most checks find none, and this reads every profile.
  let known: Promise<[string[], ParticipantNames]> | undefined
  return async (email) => {
    known ??= Promise.all([ownerNames(), peopleNames()])
    const { text, finishReason } = await generateText({
      ...model(),
      instructions: renderPromptFile(await readPromptFile(PROMPT), PROMPT, {}).output,
      prompt: JSON.stringify(evidence(email, now, ...(await known))),
      abortSignal: AbortSignal.timeout(PATIENCE_MS),
    })
    const line = finishReason === 'stop' ? cleanReminderText(text) : undefined
    if (!line) throw new Error('The model returned no usable line')
    return line
  }
}
