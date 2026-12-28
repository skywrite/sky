import { calendarEventKey } from '#lib/calendarClassification/mod.ts'
import type { CalendarEvent } from '#lib/google/mod.ts'
import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import PeopleStore from '#shared/models/Store/PeopleStore/mod.ts'
import { assert, test } from '#test'
import { askMeetingCategory } from './categoryThreshold.ts'
import { meetingCategory, meetingEvent } from './meetingCategory.ts'

const event: CalendarEvent = {
  id: 'one-on-one',
  account: 'owner@atlas.example',
  title: 'Weekly one-on-one',
  description: 'Check the release plan https://example.com/call',
  start: '2031-04-05T09:30:00Z',
  end: '2031-04-05T10:00:00Z',
  recurringEventId: 'series',
  allDay: false,
  eventType: 'default',
  status: 'confirmed',
  organizer: { email: 'jane@atlas.example' },
  attendees: [
    { email: 'owner@atlas.example', self: true, response: 'accepted' },
    { email: 'jane@ATLAS.example', self: false, response: 'accepted' },
    { email: 'unavailable@example.org', self: false, response: 'declined' },
  ],
}

test('an explicit occurrence disambiguates overlapping calendar meetings', () => {
  const other = { ...event, id: 'other' }
  const when = '2031-04-05 09:30'
  const slot = { when, title: event.title, key: calendarEventKey(event) }
  assert({
    given: 'two matching titles, a selected occurrence, a missing occurrence, and a voice memo after the call',
    should: 'require a unique match and never borrow another event from the same slot',
    actual: [
      meetingEvent([event, other], when),
      meetingEvent([other, event], when, slot)?.event.id,
      meetingEvent([other], when, slot),
      meetingEvent([event], '2031-04-05 09:37')?.relation,
      meetingEvent([event], '2031-04-05 10:05'),
      meetingEvent([event], '2031-04-05 10:05', undefined, true)?.relation,
    ],
    expected: [null, event.id, null, 'matches', null, 'just-after'],
  })
})

test('meeting category uses the write-up, spread-out excerpts and evidence from the matched calendar and people', async () => {
  const people = await PeopleStore.build([])
  people.set(
    '/notebook/people/Jane.md',
    '---\nname: Jane Doe\nemail: {business: jane@atlas.example}\norg: Atlas\nrelationship: colleague\n---\n',
  )
  for (const index of [1, 2]) {
    people.set(`/notebook/people/Alex-${index}.md`, '---\nname: Alex Smith\norg: Other\n---\n')
  }
  const calls: Array<{
    state: { calendar: unknown; relationships: unknown[]; writeup: string[]; transcriptExcerpts: string[] }
  }> = []
  const model = decisionModel('default', {
    secrets: new TestSecretsProvider({ 'typesafe/main': createSecret('tsk-test-key') }),
    fetch: (async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)))
      return Response.json({
        model: 'jev-test',
        answers: {
          category: {
            type: 'choice',
            choice: 'Professional',
            confidence: 0.8,
            probabilities: { Professional: 0.93, Personal: 0.07 },
          },
        },
        usage: { input_tokens: 500, output_tokens: 0 },
      })
    }) as typeof fetch,
  })
  const draft = {
    title: 'Release',
    when: null,
    who: ['Jane', 'Alex Smith'],
    writeup: 'The team agreed on the new pricing plan.',
    transcript:
      'How was your weekend? ' + '... '.repeat(2500) + 'Budget approved.' + '... '.repeat(2500) + 'Send the contract.',
  }
  const guess = await meetingCategory(model, draft, { event, accountCategory: 'Professional', people, sink: () => {} })
  const { calendar, relationships, writeup, transcriptExcerpts } = calls[0].state
  assert({
    given: 'a long social opening, business in the middle and end, a colleague by email, and an ambiguous name',
    should: 'include the substantive parts and only matched profiles without sending attendee addresses or call links',
    actual: [
      guess,
      calendar,
      relationships,
      writeup,
      transcriptExcerpts.map((e) => e.length),
      transcriptExcerpts[2].includes('Budget approved.'),
      transcriptExcerpts[4].endsWith('Send the contract.'),
      JSON.stringify(calls).includes('@'),
    ],
    expected: [
      { category: 'Professional', confidence: 0.93 },
      {
        title: event.title,
        description: 'Check the release plan',
        recurring: true,
        accountCategory: 'Professional',
        organizer: 'same custom domain as owner',
        attendeeEmailDomains: ['same custom domain as owner'],
      },
      [{ name: 'Jane Doe', family: false, organization: 'Atlas', relationship: 'colleague' }],
      [draft.writeup],
      [1000, 1000, 1000, 1000, 1000],
      true,
      true,
      false,
    ],
  })
  await meetingCategory(
    model,
    { ...draft, transcript: 'Call about a hike.' },
    {
      event: {
        ...event,
        account: 'owner@outlook.com',
        organizer: { self: true },
        attendees: [{ email: 'friend@outlook.com', self: false, response: 'accepted' }],
      },
      sink: () => {},
    },
  )
  const publicCalendar = calls[1].state.calendar as { attendeeEmailDomains: string[]; accountCategory: unknown }
  assert({
    given: 'a shared consumer provider and an account with no explicit category',
    should: 'give neither a company match nor a default work label, and keep the short transcript whole',
    actual: [publicCalendar.attendeeEmailDomains, publicCalendar.accountCategory, calls[1].state.transcriptExcerpts],
    expected: [['public provider'], null, ['Call about a hike.']],
  })
})

test('meeting review asks about a personal prediction even above the confidence threshold', () => {
  const work = { category: 'Professional' as const, confidence: 0.85 }
  const personal = { category: 'Personal' as const, confidence: 0.99 }
  assert({
    given: 'the boundary, uncertainty, a tie, a personal guess, an outage and a manual override',
    should: 'require a category for uncertain or personal guesses until the person chooses',
    actual: [
      ...[work, { ...work, confidence: 0.849 }, { category: null, confidence: 0.5 }, personal, null].map((guess) =>
        askMeetingCategory({ guess, picked: null }),
      ),
      askMeetingCategory({ guess: personal, picked: 'Professional' }),
    ],
    expected: [false, true, true, true, false, false],
  })
})
