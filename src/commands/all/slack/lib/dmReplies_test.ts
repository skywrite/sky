import { spyOn } from 'bun:test'
import { assert, test } from '#test'
import { slackConnection } from './agentSlack.ts'
import { reviewSlackMessage, slackReplyOptions } from './send.ts'

test('Slack Enterprise replies keep the selected account when the source is a verified team permalink', async () => {
  const org = 'https://atlas.enterprise.slack.com'
  const team = 'https://studio.slack.com'
  const sender = 'U0SELF0001'
  const peer = 'U0JANE0001'
  const enterprise = 'E0ATLAS001'
  const parent = { ts: '1739447467.000123', user: peer, text: 'Can you check the plan?' }
  const path = (id: string) => `/archives/${id}/p1739447467000123`
  const teamAuth = { user_id: sender, enterprise_id: enterprise, team_id: 'T0STUDIO01', url: team }
  const credentials = spyOn(slackConnection, 'credentials').mockImplementation(async (selector) => ({
    workspace: selector === team ? team : org,
    token: selector === team ? 'team' : 'org',
  }))
  let source = parent
  const unexpected: string[] = []
  const requests = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const { origin, pathname } = new URL(String(input))
    const form = init!.body as URLSearchParams
    const channel = form.get('channel')
    const ok = (body: object) => Response.json({ ok: true, ...body })
    if (form.get('token') !== (origin === team ? 'team' : 'org')) unexpected.push('wrong account')
    if (pathname === '/api/auth.test')
      return ok(
        origin === team ? teamAuth : { user_id: sender, enterprise_id: enterprise, team_id: enterprise, url: org },
      )
    if (pathname === '/api/conversations.replies' && form.get('ts') === parent.ts && channel)
      return ok({ messages: [origin === team ? source : parent] })
    if (pathname === '/api/conversations.info' && channel)
      return ok({
        channel: channel.startsWith('D') ? { id: channel, is_im: true, user: peer } : { id: channel, name: 'atlas' },
      })
    if (pathname === '/api/users.info') return ok({ user: { id: peer, real_name: 'Jane Doe' } })
    unexpected.push(pathname)
    throw new Error('Unexpected Slack call')
  }) as typeof fetch)
  try {
    for (const [kind, to] of [
      ['dm', 'D0JANE0001'],
      ['channel', 'C0ATLAS001'],
    ] as const) {
      const replyTo = team + path(to)
      const options = await slackReplyOptions(undefined, replyTo)
      const review = await reviewSlackMessage('draft', { kind, to, replyTo }, 'I will check.')
      assert({
        given: `a ${kind} link from a team in the same Grid organization`,
        should: 'verify the same root on both connections and return the selected account’s canonical link',
        actual: [
          options.workspace,
          'recipient' in options && options.recipient.kind,
          options.messages[0]?.url,
          review.workspace,
          review.thread?.url,
        ],
        expected: [org, kind, org + path(to), org, org + path(to)],
      })
    }
    const rejected = async (workspace = team) =>
      slackReplyOptions(undefined, workspace + path('C0ATLAS001')).then(
        () => false,
        () => true,
      )
    const unknown = await rejected('https://other.slack.com')
    teamAuth.enterprise_id = 'E0OTHER001'
    const foreign = await rejected()
    teamAuth.enterprise_id = enterprise
    teamAuth.user_id = peer
    const differentUser = await rejected()
    teamAuth.user_id = sender
    source = { ...parent, text: 'Unrelated message' }
    assert({
      given: 'an unverified host, another organization, another sender or a different message at the same timestamp',
      should: 'block all four without any writes',
      actual: [unknown, foreign, differentUser, await rejected(), unexpected],
      expected: [true, true, true, true, []],
    })
  } finally {
    requests.mockRestore()
    credentials.mockRestore()
  }
})

test('Slack thread previews clean mrkdwn headings, drop decorative rules, and fall back to attachments', async () => {
  const workspace = 'https://atlas.slack.com'
  const sender = 'U0SELF0001'
  const peer = 'U0JANE0001'
  const channel = 'D0JANE0001'
  const ts = '1739447467.000123'
  const link = `${workspace}/archives/${channel}/p1739447467000123`
  let row: Record<string, unknown> = {
    ts,
    user: peer,
    text: [
      '*Quarterly Approvals*',
      '*===================*',
      'I will review <https://example.com/plan|all six items> &amp; share feedback by 18:00 UTC.',
    ].join('\n'),
  }
  const credentials = spyOn(slackConnection, 'credentials').mockResolvedValue({ workspace, token: 'test' })
  const requests = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown) => {
    const { pathname } = new URL(String(input))
    const ok = (body: object) => Response.json({ ok: true, ...body })
    if (pathname === '/api/auth.test') return ok({ user_id: sender, user: 'alex', url: workspace })
    if (pathname === '/api/conversations.info') return ok({ channel: { id: channel, is_im: true, user: peer } })
    if (pathname === '/api/conversations.replies') return ok({ messages: [row] })
    if (pathname === '/api/users.info') return ok({ user: { id: peer, real_name: 'Jane Doe' } })
    throw new Error(`Unexpected Slack call: ${pathname}`)
  }) as typeof fetch)
  try {
    const options = await slackReplyOptions(undefined, link)
    const review = await reviewSlackMessage('draft', { kind: 'dm', to: channel, replyTo: link }, 'Sounds good.')
    row = { ts, user: peer, text: '', attachments: [{ title: 'Atlas Deck', text: 'Updated _pricing_ slides.' }] }
    const attached = await slackReplyOptions(undefined, link)
    assert({
      given: 'a formatted multi-line Slack root message and an attachment-only root message',
      should: 'strip mrkdwn/dividers into structured title+body previews and fall back to attachment text',
      actual: [options.messages[0], review.thread, attached.messages[0]],
      expected: [
        {
          channel,
          ts,
          url: link,
          title: 'Quarterly Approvals',
          body: 'I will review all six items & share feedback by 18:00 UTC.',
          excerpt: 'Quarterly Approvals — I will review all six items & share feedback by 18:00 UTC.',
          fromSelf: false,
        },
        {
          channel,
          ts,
          url: link,
          title: 'Quarterly Approvals',
          body: 'I will review all six items & share feedback by 18:00 UTC.',
          excerpt: 'Quarterly Approvals — I will review all six items & share feedback by 18:00 UTC.',
          fromSelf: false,
        },
        {
          channel,
          ts,
          url: link,
          title: 'Atlas Deck',
          body: 'Updated pricing slides.',
          excerpt: 'Atlas Deck — Updated pricing slides.',
          fromSelf: false,
        },
      ],
    })
  } finally {
    requests.mockRestore()
    credentials.mockRestore()
  }
})
