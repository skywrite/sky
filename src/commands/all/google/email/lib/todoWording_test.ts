import { MockLanguageModelV4 } from 'ai/test'
import type { GmailMessage } from '#lib/google/mod.ts'
import { assert, test } from '#test'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createParticipantNames } from './participants.ts'
import { createTodoWriter } from './todoWording.ts'

const LINE = 'Send Jane the signed form.'
const NOW = new ZonedDateTime(new PlainDateTime('2031-03-16T08:00:00'), 'America/Chicago')

function message(id: string, at: string, bodyText: string, from: string, labelIds: string[] = []): GmailMessage {
  return {
    id,
    threadId: 'a1',
    date: new ZonedDateTime(new PlainDateTime(at), 'UTC').toDateValue(),
    subject: 'Atlas form',
    from: { name: from, address: `${from.split(' ')[0].toLowerCase()}@example.com` },
    labelIds,
    bodyText,
    attachments: [],
  }
}

const request = message('m1', '2031-03-15T02:30:00', 'Can you send the signed form by Monday?', 'Jane Doe')
const promise = message('m2', '2031-03-15T15:00:00', 'I will send it tomorrow.', 'Alex Smith', ['SENT'])
const thanks = message('m3', '2031-03-15T16:00:00', 'Thank you!', 'Jane Doe')
const email = { mailbox: 'alex@example.com', marked: promise, thread: [request, promise, thanks] }

function fixture() {
  const control = { text: LINE, finishReason: 'stop' as 'stop' | 'length', namesLoaded: 0 }
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text: control.text }],
      finishReason: { unified: control.finishReason, raw: control.finishReason },
      usage: {
        inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 20, text: 20, reasoning: 0 },
      },
      warnings: [],
    }),
  })
  const write = createTodoWriter(
    {
      now: NOW,
      ownerNames: async () => ['Alex Smith', 'Alex'],
      peopleNames: async () => {
        control.namesLoaded++
        return createParticipantNames()
      },
    },
    () => ({ model }),
  )
  return { control, model, write }
}

test('the model is told who wrote what, when, and which message was labeled', async () => {
  const { control, model, write } = fixture()
  const lines = [await write(email), await write(email)]
  const [question] = model.doGenerateCalls[0].prompt.flatMap((part) => (part.role === 'user' ? part.content : []))
  const evidence = JSON.parse(question.type === 'text' ? question.text : '')
  const brief = ({ from, sent, text: body }: Record<string, string>) => [from, sent, body]
  assert({
    given: "the reader's own reply labeled in a thread, sent from Chicago",
    should: 'mark it as theirs, keep the messages around it apart, and give every time as it was for the reader',
    actual: {
      now: evidence.now,
      reader: evidence.reader,
      labeled: brief(evidence.labeledEmail),
      before: evidence.before.map(brief),
      after: evidence.after.map(brief),
    },
    expected: {
      now: 'Sunday, 2031-03-16 08:00',
      reader: { names: ['Alex Smith', 'Alex'], email: 'alex@example.com' },
      labeled: ['the reader', 'Saturday, 2031-03-15 10:00', 'I will send it tomorrow.'],
      before: [['Jane Doe', 'Friday, 2031-03-14 21:30', 'Can you send the signed form by Monday?']],
      after: [['Jane Doe', 'Saturday, 2031-03-15 11:00', 'Thank you!']],
    },
  })
  assert({
    given: 'two emails in one check',
    should: 'return a line for each and read the people in the notebook once',
    actual: [lines, control.namesLoaded],
    expected: [[LINE, LINE], 1],
  })
})

test('an answer that is not one plain line is refused', async () => {
  const { control, write } = fixture()
  const outcomes: string[] = []
  for (const [text, finishReason] of [
    ['Which form do you mean?', 'stop'],
    ['- Send the form\n- Call Jane', 'stop'],
    ['Open https://example.com/form', 'stop'],
    ['Send Jane the', 'length'],
  ] as const) {
    Object.assign(control, { text, finishReason })
    outcomes.push(
      await write(email).then(
        () => 'used',
        () => 'refused',
      ),
    )
  }
  assert({
    given: 'a question, a list, a link and an answer cut short',
    should: 'refuse each, so the subject line is used instead',
    actual: outcomes,
    expected: ['refused', 'refused', 'refused', 'refused'],
  })
})
