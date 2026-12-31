import { assert, test } from '#test'
import { plainMessageExcerpt, slackMessageExcerpt, slackMessagePreview } from './excerpt.ts'

test('slackMessagePreview strips mrkdwn, drops decorative dividers and separates heading from body', () => {
  const raw = [
    '*Quarterly Approvals*',
    '*===================*',
    'I realize there are many waiting on me. I will review all today / provide feedback on all by 18:00 UTC.',
  ].join('\n')

  assert({
    given: 'a Slack message with a bold heading, bold equals-sign divider, and body paragraph',
    should: 'extract a clean title, body, and single-line excerpt with no raw asterisks or divider clutter',
    actual: slackMessagePreview(raw),
    expected: {
      title: 'Quarterly Approvals',
      body: 'I realize there are many waiting on me. I will review all today / provide feedback on all by 18:00 UTC.',
      excerpt:
        'Quarterly Approvals — I realize there are many waiting on me. I will review all today / provide feedback on all by 18:00 UTC.',
    },
  })
})

test('slackMessagePreview recognizes setext dividers, markdown headings, decorated titles and colon headers', () => {
  assert({
    given: 'several structured Slack message heading styles',
    should: 'produce clean title/body splits and readable single-line excerpts',
    actual: [
      slackMessagePreview('Weekly Sync\n-----------\nAgenda is ready for review.'),
      slackMessagePreview('## Launch Checklist\nPlease confirm dates by Thursday.'),
      slackMessagePreview('=== Release Notes ===\nShipped faster indexing.'),
      slackMessagePreview('*Action items:*\n• Review budget\n• Confirm timeline\n• Share recap'),
    ],
    expected: [
      {
        title: 'Weekly Sync',
        body: 'Agenda is ready for review.',
        excerpt: 'Weekly Sync — Agenda is ready for review.',
      },
      {
        title: 'Launch Checklist',
        body: 'Please confirm dates by Thursday.',
        excerpt: 'Launch Checklist — Please confirm dates by Thursday.',
      },
      {
        title: 'Release Notes',
        body: 'Shipped faster indexing.',
        excerpt: 'Release Notes — Shipped faster indexing.',
      },
      {
        title: 'Action items',
        body: 'Review budget · Confirm timeline · Share recap',
        excerpt: 'Action items: Review budget · Confirm timeline · Share recap',
      },
    ],
  })
})

test('slackMessagePreview cleans Slack wire tokens, HTML entities, emoji shortcodes, and formatting', () => {
  const raw =
    'Hey <@U0JANE0001|Jane>, check *Q1 &amp; Q2* _draft_ (~old~) in <https://example.com/plan?a=1&amp;b=2|Atlas &amp; Beacon> and <#C0ATLAS001|atlas> <!here> :rocket:'
  const extras =
    'Ping <!subteam^S01234567|@team> or email <mailto:jane@example.com|jane@example.com> / <tel:555-0100|555-0100> by <!date^1739447467^{date_short}|Feb 13, 2025>'

  assert({
    given: 'Slack wire links, mentions, channels, subteams, mailto/tel, dates, entities, emoji shortcodes, and mrkdwn',
    should: 'unwrap tokens, decode entities once, expand standard emoji, and strip mrkdwn markers',
    actual: [slackMessagePreview(raw), slackMessagePreview(extras)],
    expected: [
      { excerpt: 'Hey @Jane, check Q1 & Q2 draft (old) in Atlas & Beacon and #atlas @here 🚀' },
      { excerpt: 'Ping @team or email jane@example.com / 555-0100 by Feb 13, 2025' },
    ],
  })
})

test('slackMessagePreview preserves code content, URLs with underscores, identifiers, and math', () => {
  const raw =
    'Run `check_all` on `*literal*` and see <https://example.com/_draft_/page_v2> — ~50% faster (2 * 3 = 6) for snake_case_ids at 18:00.'

  assert({
    given: 'inline code, bare URLs with underscores, snake_case identifiers, tildes, multiplication, and times',
    should: 'leave technical tokens intact while removing only code backticks and link angle brackets',
    actual: slackMessagePreview(raw),
    expected: {
      excerpt:
        'Run check_all on *literal* and see https://example.com/_draft_/page_v2 — ~50% faster (2 * 3 = 6) for snake_case_ids at 18:00.',
    },
  })
})

test('slackMessagePreview handles blockquotes, fenced code, soft line breaks, and plain messages', () => {
  assert({
    given: 'a plain question, a soft-wrapped paragraph, a Slack blockquote, and a fenced code snippet',
    should: 'keep plain text identical and collapse formatting cleanly without inventing false titles',
    actual: [
      slackMessagePreview('Could you review the Atlas launch plan before tomorrow?'),
      slackMessagePreview('Could you look over the two quotes\nfor the Atlas launch before Friday?'),
      slackMessagePreview('&gt; Earlier note\nSounds good to me.'),
      slackMessagePreview('```\nnpm_run_check\n```\nAll green.'),
      slackMessagePreview('Hey Jane\n\nCan you send the deck?'),
    ],
    expected: [
      { excerpt: 'Could you review the Atlas launch plan before tomorrow?' },
      { excerpt: 'Could you look over the two quotes for the Atlas launch before Friday?' },
      { excerpt: 'Earlier note · Sounds good to me.' },
      { excerpt: 'npm_run_check · All green.' },
      { excerpt: 'Hey Jane · Can you send the deck?' },
    ],
  })
})

test('slackMessagePreview drops varied decorative rules and never returns empty for rule-only messages', () => {
  assert({
    given: 'ASCII and Unicode separator lines in messages and a divider-only message',
    should: 'remove decorative dividers between content and fall back gracefully when only a divider exists',
    actual: [
      slackMessagePreview('*Status*\n- - -\nOn track.\n───────────\nNext review Tuesday.'),
      slackMessagePreview('* * *\n*Summary*\n* * *\nReady to ship.'),
      slackMessagePreview('---'),
    ],
    expected: [
      {
        title: 'Status',
        body: 'On track. Next review Tuesday.',
        excerpt: 'Status — On track. Next review Tuesday.',
      },
      {
        title: 'Summary',
        body: 'Ready to ship.',
        excerpt: 'Summary — Ready to ship.',
      },
      { excerpt: '---' },
    ],
  })
})

test('slackMessageExcerpt truncates long messages cleanly at a word boundary', () => {
  const long =
    'Quarterly Approvals — I will review the remaining items today and provide detailed feedback on every single proposal before the evening cutoff so everyone can move forward smoothly.'

  const result = slackMessageExcerpt(long, 80)
  assert({
    given: 'a message longer than the maximum excerpt length',
    should: 'truncate on a word boundary without chopping a word in half or leaving dangling punctuation',
    actual: [result, result.length <= 80],
    expected: ['Quarterly Approvals — I will review the remaining items today and provide…', true],
  })
})

test('plainMessageExcerpt strips Markdown formatting from normalized Beeper messages', () => {
  const md = '**Atlas Update**\n\nSee [the schedule](https://example.com/schedule) and _confirm_ by Friday.'
  assert({
    given: 'Markdown text produced from Matrix HTML',
    should: 'strip Markdown markers and link syntax cleanly',
    actual: plainMessageExcerpt(md),
    expected: 'Atlas Update — See the schedule and confirm by Friday.',
  })
})
