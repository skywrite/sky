import { assert, test } from '#test'
import { slackListBlocks } from './listBlocks.ts'
import { findSlackMentions, slackComposerText } from './mentions.ts'

const jane = { id: 'U0JANE0001', name: 'Jane Doe' }
function reviewed(text: string) {
  const mentions = findSlackMentions(text)
  for (const mention of mentions) mention.selected = mention.token === '@Jane' ? jane : 'text'
  return mentions
}

test('Slack lists retain nested items and resume numbering after them', () => {
  const text = ['1. **Plan**', '   - Ask @Jane', '   - Check `@Jane`', '1. Publish', '', '```', '- @Jane', '```'].join(
    '\r\n',
  )
  const mentions = reviewed(text)
  assert({
    given: 'a numbered list with two sub-items, a reviewed name and examples in code',
    should: 'keep the nesting and emphasis, mention only in prose and resume at the second point',
    actual: slackListBlocks(text, mentions)?.[0]?.elements,
    expected: [
      {
        type: 'rich_text_list',
        style: 'ordered',
        elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'Plan', style: { bold: true } }] }],
      },
      {
        type: 'rich_text_list',
        style: 'bullet',
        indent: 1,
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Ask ' },
              { type: 'user', user_id: jane.id },
            ],
          },
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Check ' },
              { type: 'text', text: '@Jane', style: { code: true } },
            ],
          },
        ],
      },
      {
        type: 'rich_text_list',
        style: 'ordered',
        offset: 1,
        elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'Publish' }] }],
      },
      { type: 'rich_text_preformatted', elements: [{ type: 'text', text: '- @Jane' }] },
    ],
  })
  assert({
    given: 'the same approval for a private composer draft',
    should: 'leave the list markers for the draft composer to parse',
    actual: slackComposerText(text, mentions),
    expected: text.replaceAll('\r\n', '\n').replace('**Plan**', '*Plan*').replace('@Jane', '<@U0JANE0001>'),
  })
})

test('Slack list items can only ping the people approved for those occurrences', () => {
  const text = '- @Jane and @Alex\n- @here <!channel>\n- [@Jane](https://example.com/@Jane)\n- **@Jane**'
  const list = slackListBlocks(text, reviewed(text))?.[0]?.elements[0]
  assert({
    given: 'a repeated name, a name kept as text, broadcast syntax and a link label',
    should: 'create user elements only at the two reviewed mentions',
    actual: list?.type === 'rich_text_list' && list.elements.map((item) => item.elements),
    expected: [
      [
        { type: 'user', user_id: jane.id },
        { type: 'text', text: ' and ' },
        { type: 'text', text: '@Alex' },
      ],
      [{ type: 'text', text: '@here <!channel>' }],
      [{ type: 'link', url: 'https://example.com/@Jane', text: '@Jane' }],
      [{ type: 'user', user_id: jane.id }],
    ],
  })
})

test('Slack leaves list-like examples on the ordinary mention path', () => {
  const text = '@Jane, check `- example` and these lines.\n\n```\n- one\n- two\n```'
  assert({
    given: 'list markers only in code',
    should: 'send no list blocks',
    actual: slackListBlocks(text, reviewed(text)),
    expected: undefined,
  })
})
