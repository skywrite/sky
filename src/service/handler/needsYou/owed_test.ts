import { assert, test } from '#test'
import { promiseRows } from './owed.ts'
import { NOW } from './testHelpers.ts'

const PEOPLE = ['Jane Doe', 'Tom Okafor', 'Sands and Rivera']
const linkOf = (name: string) => (PEOPLE.includes(name) ? `/people/${name.toLowerCase().replaceAll(' ', '-')}` : null)

test('promiseRows() names everyone a promise was made to', () => {
  const saidTo = (to: string) => {
    const commitment = { day: '2026-01-10', words: 'Send the photos', to, due: '', file: 'summary.md' }
    const promise = {
      id: 'one',
      commitment,
      line: 'You promised {to} the photos',
      todo: '',
      personal: false,
      due: null,
    }
    const [row] = promiseRows([promise], { now: NOW, linkOf })
    return [row!.line.text, row!.line.names.map(({ name }) => name)]
  }
  assert({
    given:
      'one person, two of them, a note on who they are, a name with "and" in it, a team, and words that name nobody',
    should: 'link each known name, and keep the rest as it was written',
    actual: [
      'Jane Doe',
      'Jane Doe, Tom Okafor (Atlas)',
      'Sands and Rivera',
      'Jane Doe and the Atlas team',
      '(Atlas)',
    ].map(saidTo),
    expected: [
      ['You promised Jane Doe the photos.', ['Jane Doe']],
      ['You promised Jane Doe and Tom Okafor the photos.', ['Jane Doe', 'Tom Okafor']],
      ['You promised Sands and Rivera the photos.', ['Sands and Rivera']],
      ['You promised Jane Doe and the Atlas team the photos.', ['Jane Doe']],
      ['You promised (Atlas) the photos.', []],
    ],
  })
})
