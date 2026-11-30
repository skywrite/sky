import { assert, test } from '#test'
import { readFrontmatter } from './model.ts'
import { readSlackRecipients } from './slackRecipients.ts'

test('Slack recipients link to the channel named by a saved Slack URL', () => {
  const archive = 'https://atlas.enterprise.slack.com/archives/C12345678'
  const client = 'https://app.slack.com/client/T12345678/G12345678'
  const links = [
    `${archive}/p1739447467000000?thread_ts=1739447400.000000&cid=C12345678`,
    `${archive}/`,
    `${client}/thread/G12345678-1739447467.000000`,
    'slack://channel?team=T12345678&id=G12345678&message=1739447467.000000',
  ]
  assert({
    given: 'Slack message, channel, client, and app links in captures with medium Slack',
    should: 'keep the workspace and channel identity and open the channel directly',
    actual: links.map(
      (link) =>
        readSlackRecipients(readFrontmatter(`medium: Slack\nto: "#atlas-planning"\nlink: ${link}`).rows)?.channelHref,
    ),
    expected: [archive, archive, client, client],
  })
})

test('Slack channel recipients can be displayed without a link', () => {
  const link = 'https://atlas.slack.com/archives/C12345678/p1739447467000000'
  const bodies = [
    'medium: Slack\nto: "#atlas-planning"',
    `medium: Slack\nto: ["#atlas-planning", "#atlas-review"]\nlink: ${link}`,
    'medium: Slack\nto: "#atlas-planning"\nlink: https://atlas.slack.com.example.com/archives/C12345678',
    'medium: Slack\nto: "#atlas-planning"\nlink: https://atlas.slack.com/archives/D12345678/p1739447467000000',
    `medium: Email\nto: "#atlas-planning"\nlink: ${link}`,
  ]
  assert({
    given: 'missing, ambiguous, non-Slack, direct message, and non-channel capture metadata',
    should: 'identify Slack recipients and leave their channel links empty when the destination is uncertain',
    actual: bodies.map((body) => readSlackRecipients(readFrontmatter(body).rows)),
    expected: [
      { channelHref: undefined },
      { channelHref: undefined },
      { channelHref: undefined },
      { channelHref: undefined },
      undefined,
    ],
  })
})
