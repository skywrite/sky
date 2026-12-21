import { WorkstreamSchema } from '#lib/workstreams/types.ts'
import { assert, test } from '#test'
import { timelineSpan } from './timelineSpan.ts'

test('Project timeline shows dates across weeks without filling quiet weeks', () => {
  const work = WorkstreamSchema.parse({
    id: 'atlas',
    title: 'Atlas',
    created: '2031-01-01',
    updated: '2031-03-04',
    due: '2031-03-31',
    activities: [
      {
        id: 'a',
        title: 'Compare options',
        start: '2031-01-05',
        participation: [
          { day: '2031-02-05', title: 'Compare options', state: 'ready' },
          { day: '2031-01-25', title: 'Old plan', state: 'ready', removed: true },
        ],
      },
      { id: 'b', title: 'Select route', kind: 'decision', state: 'done', resolvedOn: '2031-02-05' },
      { id: 'c', title: 'Old trip', due: '2031-01-07', state: 'canceled' },
    ],
  })
  assert({
    given: 'a plan, a Today entry and a decision on the same day, and a distant deadline',
    should: 'combine events by day and leave out removed or canceled work',
    actual: timelineSpan(work),
    expected: [
      { day: '2031-01-05', titles: ['Compare options'] },
      { day: '2031-02-05', titles: ['Compare options', 'Select route'] },
      { day: '2031-03-31', titles: ['Project due'] },
    ],
  })
})
