import { assert, test } from '#test'
import { nudgeEntry, nudgeInput, nudgeMeaning, versionOf } from './nudge.ts'
import { owed, step } from './testHelpers.ts'

test('versionOf()', () => {
  const item = owed()
  const version = versionOf(item)
  assert({
    given: 'another weight, a new step, another state',
    should: 'change only with what happened to it',
    actual: [
      versionOf({ ...item, weight: 'high' } as typeof item) === version,
      versionOf({ ...item, steps: [...item.steps, step('news', '2026-01-08 09:00', 'Jane Doe', 'Soon.')] }) === version,
      versionOf({ ...item, state: 'delivered' }) === version,
    ],
    expected: [true, false, false],
  })
})

test('nudgeEntry()', () => {
  const entry = nudgeEntry(owed())!
  assert({
    given: 'something owed',
    should: 'be a message to the person who owes it, with what was said',
    actual: [entry.senderName, entry.medium, entry.kind, entry.summary, entry.context?.messages],
    expected: [
      'Jane Doe',
      'Slack',
      'dm',
      'Jane Doe hasn’t sent the signed NDA.',
      [
        { from: 'You', time: '2026-01-07 09:15', body: 'Can you get the NDA signed this week?', requested: true },
        { from: 'Jane Doe', time: '2026-01-07 09:40', body: 'Yes, you will have it by Friday.' },
      ],
    ],
  })
  assert({
    given: 'nowhere to write, or nothing owed any more',
    should: 'be nothing to send',
    actual: [nudgeEntry(owed({ place: undefined })), nudgeEntry(owed({ state: 'delivered' }))],
    expected: [null, null],
  })
})

test('nudgeMeaning()', () => {
  assert({
    given: 'something with a day, and something without',
    should: 'name the thing, and the day when there is one',
    actual: [nudgeMeaning(owed()), nudgeMeaning(owed({ due: null }))],
    expected: [
      'Ask Jane Doe how it stands with this: the signed NDA. Jane Doe hasn’t sent the signed NDA. It was asked for by Friday, 2026-01-09.',
      'Ask Jane Doe how it stands with this: the signed NDA. Jane Doe hasn’t sent the signed NDA.',
    ],
  })
})

test('nudgeInput()', () => {
  const place = owed().place!
  const mail = {
    via: 'Gmail',
    oneToOne: true,
    target: {
      medium: 'Email' as const,
      account: 'sam@example.com',
      thread: 't1',
      link: 'https://mail.google.com/mail/#all/t1',
      to: 'jane@example.com',
    },
  }
  const input = (over: Parameters<typeof owed>[0]) => nudgeInput(nudgeEntry(owed(over))!, 'Ask.')
  const forms = [input({}), input({ place: { ...place, oneToOne: false } }), input({ place: mail })]
  assert({
    given: 'a direct message, a thread others read, and a mail',
    should: 'ask for the form that belongs there',
    actual: forms.map(({ instruction = '' }) =>
      ['It is a direct message', 'Start with @Jane Doe', 'existing email thread'].filter((part) =>
        instruction.includes(part),
      ),
    ),
    expected: [['It is a direct message'], ['Start with @Jane Doe'], ['existing email thread']],
  })
  assert({
    given: 'a mail',
    should: 'write in its thread',
    actual: forms.map(({ gmailReplyTo }) => gmailReplyTo),
    expected: [undefined, undefined, { account: 'sam@example.com', threadId: 't1' }],
  })
})
