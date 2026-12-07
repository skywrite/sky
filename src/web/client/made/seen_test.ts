import { assert, test } from '#test'
import { isFresh, markSeen, readSeen } from './seen.ts'

function memory(): Pick<Storage, 'getItem' | 'setItem'> & { values: Map<string, string> } {
  const values = new Map<string, string>()
  return { values, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) }
}

test('what a browser has seen only moves forward, and a first visit calls nothing new', () => {
  const storage = memory()
  assert({
    given: 'a browser that has never opened Sky Made',
    should: 'have seen nothing, and call nothing new',
    actual: [readSeen(storage), isFresh('2026-12-06 08:42', readSeen(storage))],
    expected: [null, false],
  })

  markSeen('2026-12-05 16:20', storage)
  markSeen('2026-12-03 10:00', storage)
  assert({
    given: 'the page opened on a newest thing, then told of an older one',
    should: 'keep the newer time',
    actual: readSeen(storage),
    expected: '2026-12-05 16:20',
  })
  assert({
    given: 'things made before, at, and after that time',
    should: 'call only the later one new',
    actual: ['2026-12-05 09:30', '2026-12-05 16:20', '2026-12-06 08:42'].map((created) =>
      isFresh(created, readSeen(storage)),
    ),
    expected: [false, false, true],
  })
})
