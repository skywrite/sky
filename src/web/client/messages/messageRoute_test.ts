import { assert, test } from '#test'
import { messageHref, messageRouteOf } from './messageRoute.ts'

test({ name: 'message page - a message file under a day has its own address' }, () => {
  assert({
    given: 'a message file in either time layout, a meeting, and a profile',
    should: 'give the page address for the messages only',
    actual: [
      messageHref('time/2026/W11/03-10/actions/messages/07-33_slack_Sam-Rivera_Launch review.md'),
      messageHref('time/2026/03/09-15/03-10/actions/messages/07-33_slack_Sam-Rivera.md'),
      messageHref('time/2026/W11/03-10/actions/meetings/14-00_Zoom_Jane-Doe.md'),
      messageHref('people/Jane-Doe.md'),
    ],
    expected: [
      '/2026-03-10/messages/07-33_slack_Sam-Rivera_Launch%20review',
      '/2026-03-10/messages/07-33_slack_Sam-Rivera',
      null,
      null,
    ],
  })
})

test({ name: 'message page - the address reads back as a day and a file name' }, () => {
  assert({
    given: 'a conversation address, a meeting address, a day, and a broken escape',
    should: 'read only the conversation',
    actual: [
      messageRouteOf('/2026-03-10/messages/07-33_slack_Sam-Rivera_Launch%20review'),
      messageRouteOf('/2026-03-10/meetings/14-00_Zoom_Jane-Doe'),
      messageRouteOf('/2026-03-10'),
      messageRouteOf('/2026-03-10/messages/%E0%A4%A'),
    ],
    expected: [{ ymd: '2026-03-10', slug: '07-33_slack_Sam-Rivera_Launch review' }, null, null, null],
  })
})
