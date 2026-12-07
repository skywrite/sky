import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { beeperNotice } from './notice.ts'

const NOW = Instant.from('2026-12-04T15:00:00Z').epochMilliseconds
const ago = (hours: number) => Instant.fromEpochMilliseconds(NOW - hours * 3_600_000).toString()

test('beeper notice - speaks up once no sync has finished for two hours, with the reason', () => {
  const closed = 'Beeper Desktop is closed, and it did not start when Sky opened it. Open it from Applications.'
  assert({
    given:
      'a failing run whose last finished sync was 1 hour, 3 hours and 3 days ago, one with none yet, and a clean run',
    should: 'stay quiet under two hours and before any finished sync, then say how long and why',
    actual: [
      beeperNotice({ nowMs: NOW, failure: closed, lastFinished: ago(1) }),
      beeperNotice({ nowMs: NOW, failure: closed, lastFinished: ago(3) }),
      beeperNotice({ nowMs: NOW, failure: closed, lastFinished: ago(72) }),
      beeperNotice({ nowMs: NOW, failure: closed }),
      beeperNotice({ nowMs: NOW, stuck: [] }),
    ],
    expected: [
      null,
      { title: 'Beeper sync paused', message: `No Beeper chats have been saved for 3 hours. ${closed}` },
      { title: 'Beeper sync paused', message: `No Beeper chats have been saved for 3 days. ${closed}` },
      null,
      null,
    ],
  })
})

test('beeper notice - names the chats Beeper has left unanswered for two hours', () => {
  const tail =
    'so new messages there are not saved. Your other chats still save, and Sky tries again every hour. ' +
    'Quit and reopen Beeper Desktop to clear it.'
  assert({
    given: 'a chat unanswered for an hour, one for 3 hours beside it, and two for 3 and 5 hours',
    should: 'wait out the first two hours, then name each long one with the longest wait',
    actual: [
      beeperNotice({ nowMs: NOW, stuck: [{ chat: 'Atlas team', since: ago(1) }] }),
      beeperNotice({
        nowMs: NOW,
        stuck: [
          { chat: 'Atlas team', since: ago(1) },
          { chat: 'Book club', since: ago(3) },
        ],
      }),
      beeperNotice({
        nowMs: NOW,
        stuck: [
          { chat: 'Atlas team', since: ago(3) },
          { chat: 'Book club', since: ago(5) },
        ],
      }),
    ],
    expected: [
      null,
      {
        title: 'Beeper skipping a chat',
        message: `Beeper Desktop stopped answering for Book club 3 hours ago, ${tail}`,
      },
      {
        title: 'Beeper skipping 2 chats',
        message: `Beeper Desktop stopped answering for Atlas team, Book club 5 hours ago, ${tail}`,
      },
    ],
  })
})
