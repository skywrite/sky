import { assert, test } from '#test'
import { withPlaces } from './places.ts'
import { line, owed, step, talk } from './testHelpers.ts'

test('withPlaces()', () => {
  const asked = { ...step('asked', '2026-01-07 09:15', null, 'x'), link: 'https://example.slack.com/archives/C1/p1' }
  const channel = talk([line('2026-01-07 09:15', 'Sam Owner', 'x')], {
    id: 'Slack:channel:C1',
    person: undefined,
    place: {
      via: 'Slack',
      oneToOne: false,
      target: { medium: 'Slack', link: 'https://example.slack.com/archives/C1/p9' },
    },
  })
  const chat = (at: string, name: string) =>
    talk([line(at, 'Jane Doe', 'hi')], {
      id: `Beeper:a:${name}`,
      source: name,
      person: 'jane doe',
      place: { via: name, oneToOne: true, target: { medium: 'Beeper', account: 'a', chat: name, network: name } },
    })
  const meeting = { ...step('promised', '2026-01-07 14:00', 'Jane Doe', 'x'), talk: 'Meeting:notes.md' }
  const bare = { place: undefined }
  const [thread, met, unknown, kept] = withPlaces(
    [
      owed({ ...bare, steps: [{ ...asked, talk: 'Slack:channel:C1' }] }),
      owed({ ...bare, steps: [meeting] }),
      owed({ ...bare, who: 'Alex Roe', steps: [meeting] }),
      owed(),
    ],
    [channel, chat('2026-01-02 10:00', 'Signal'), chat('2026-01-06 10:00', 'iMessage')],
  )
  assert({
    given: 'something asked in a Slack channel',
    should: 'answer that very message',
    actual: thread!.place?.target,
    expected: { medium: 'Slack', link: 'https://example.slack.com/archives/C1/p1' },
  })
  assert({
    given: 'something from a meeting',
    should: 'use the latest chat with that person alone, or none',
    actual: [met!.place?.via, unknown!.place],
    expected: ['iMessage', undefined],
  })
  const mail = (others: { name?: string; address: string }[]) =>
    talk([line('2026-01-07 09:15', 'Sam Owner', 'x')], {
      id: 'Email:sam@example.com:t1',
      source: 'Gmail',
      person: undefined,
      place: undefined,
      mail: { account: 'sam@example.com', thread: 't1', others },
    })
  const jane = { name: 'Jane Doe', address: 'jane@example.com' }
  const john = { address: 'john@example.com' }
  const written = { ...bare, steps: [{ ...asked, talk: 'Email:sam@example.com:t1' }] }
  const to = (who: string, others: { name?: string; address: string }[]) => {
    const target = withPlaces([owed({ ...written, who })], [mail(others)])[0]!.place?.target
    return target?.medium === 'Email' ? target.to : null
  }
  assert({
    given: 'a mail to one or to several people',
    should: 'write to the one who owes it, and to nobody when it is unclear who that is',
    actual: [
      to('Jane Doe', [john, jane]),
      to('john@example.com', [john, jane]),
      to('John Smith', [john]),
      to('John Smith', [john, jane]),
    ],
    expected: ['jane@example.com', 'john@example.com', 'john@example.com', null],
  })
  assert({ given: 'a place found earlier', should: 'keep it', actual: kept!.place, expected: owed().place })
})
