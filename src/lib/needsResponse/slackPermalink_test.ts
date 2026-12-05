import { SlackApiError } from '#commands/all/slack/lib/slack-api.ts'
import { assert, test } from '#test'
import { resolveNeedsResponseSlackPermalink } from './slackPermalink.ts'

test('resolveNeedsResponseSlackPermalink uses a browser link when Slack restricts the permalink API', async () => {
  const workspace = 'https://atlas.slack.com'
  const channel = 'C0ATLAS0001'
  const ts = '1700000000.000200'
  const root = '1700000000.000100'
  const canonical = `${workspace}/archives/${channel}/p1700000000000200?thread_ts=${root}&cid=${channel}`
  const resolve = (mode: 'canonical' | 'reply' | 'other message') =>
    resolveNeedsResponseSlackPermalink(workspace, channel, ts, async (method) => {
      if (method === 'chat.getPermalink') {
        if (mode === 'canonical') return { permalink: canonical }
        throw new SlackApiError('enterprise_is_restricted')
      }
      return { messages: [{ ts: mode === 'reply' ? ts : root, thread_ts: root }] }
    })

  assert({
    given: 'a canonical link, an Enterprise restriction with the reply available, and an unrelated returned message',
    should: 'use the canonical link or the exact reply with its parent when available',
    actual: await Promise.all([resolve('canonical'), resolve('reply'), resolve('other message')]),
    expected: [
      canonical,
      `${workspace}/messages/${channel}/p1700000000000200?thread_ts=${root}&skip_today=1`,
      undefined,
    ],
  })
})
