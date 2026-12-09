import { assert, test } from '#test'
import { savedLabel } from './OutOfReachLine.tsx'

test('a saved day says when it was saved', () => {
  assert({
    given: 'a day saved earlier today',
    should: 'give the time alone',
    actual: savedLabel('2030-04-08 14:40', '2030-04-08'),
    expected: 'saved 14:40',
  })

  assert({
    given: 'a day saved after midnight, before the next day was started',
    should: 'keep the notebook clock’s hour past 24, with the day it belongs to',
    actual: savedLabel('2030-04-08 25:30', '2030-04-09'),
    expected: 'saved 2030-04-08 25:30',
  })

  assert({
    given: 'a day saved on an earlier date',
    should: 'give the date with the time',
    actual: savedLabel('2030-04-05 09:15', '2030-04-08'),
    expected: 'saved 2030-04-05 09:15',
  })
})
