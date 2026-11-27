import { assert, test } from '#test'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { CURRENT_TIME_TOOL, currentTimeTool } from './clockTool.ts'

const at = (date: string, time: string) => new ZonedDateTime(new PlainDateTime({ date, time }), 'America/Chicago')

test('current_time reads the time fresh, and says how the notebook day stands', async () => {
  const system = at('2026-03-12', '18:15')
  const tool = (notebookNow: (now: ZonedDateTime) => ZonedDateTime) =>
    currentTimeTool({ timeDir: '/notebook/time', now: () => system, notebookNow })
  assert({
    given: 'a notebook day that is today, one still open from yesterday, and none started',
    should: 'give the time now with its zone, then the notebook day in each case',
    actual: [
      tool((now) => now).definition.name,
      await tool(() => system).run({}),
      await tool(() => at('2026-03-11', '42:15')).run({}),
      await tool(() => {
        throw new Error('Unable to compute the current date / time: no day has been started.')
      }).run({}),
    ],
    expected: [
      CURRENT_TIME_TOOL,
      "It is Thursday, March 12, 2026, 6:15 PM (America/Chicago). The notebook's day is today.",
      "It is Thursday, March 12, 2026, 6:15 PM (America/Chicago). The notebook's day is still Wednesday, March 11, 2026: no new day has been started yet.",
      'It is Thursday, March 12, 2026, 6:15 PM (America/Chicago). No notebook day has been started.',
    ],
  })
})
