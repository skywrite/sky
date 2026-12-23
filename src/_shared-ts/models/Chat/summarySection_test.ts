import { aiModelForTask, taskProfile } from '#shared/ai/models.ts'
import type { SkyConfig } from '#shared/config/types.ts'
import { assert, test } from '#test'
import {
  cleanSummaryText,
  parseChatRecap,
  summaryPrompt,
  summaryTranscript,
  writeChatSummary,
} from './summarySection.ts'

test('the closing title and summary follow the current task assignment', () => {
  const config: SkyConfig['ai'] = {
    models: { strong: '', fast: '', transcription: '' },
    roles: { reasoning: 'default-opus-5.6' },
    profiles: { atlas: { provider: 'ollama', model: 'atlas-local' } },
  }
  const current = () => [
    taskProfile('chat-summary', config),
    aiModelForTask('chat-summary', config).providerOptions?.anthropic?.effort,
  ]
  const initial = current()
  config.taskAssignments = { 'chat-summary': { kind: 'preset', value: 'atlas' } }
  const pinned = current()
  config.taskAssignments = {}
  assert({
    given: 'the default role, a pinned local model, then a reset',
    should: 'use Reasoning at High where available and respect the next assignment',
    actual: [initial, pinned, current()],
    expected: [
      ['default-opus-5.6', 'high'],
      ['atlas', undefined],
      ['default-opus-5.6', 'high'],
    ],
  })
})

test('summaryTranscript keeps changes of direction between long replies', () => {
  const turns = [
    { role: 'user', content: 'Check the Atlas quote.' },
    { role: 'assistant', content: 'Pricing details. '.repeat(1000) + 'The quote expired.' },
    { role: 'user', content: 'Review the renewal process instead.' },
    { role: 'assistant', content: 'Renewal steps. '.repeat(1000) + 'Jane owns renewals.' },
    { role: 'user', content: 'Thanks.' },
  ] as const
  const whole = summaryTranscript([...turns], 'Jane', 400_000)
  const limited = summaryTranscript([...turns], 'Jane', 800)
  assert({
    given: 'a change of subject surrounded by two long answers and a short acknowledgment',
    should: 'keep every message when possible and retain the pivot and both conclusions even when space runs out',
    actual: [
      whole.includes(turns[1].content),
      whole.includes(turns[3].content),
      limited.length <= 800,
      limited.includes('The quote expired.\n\nJane: Review the renewal process instead.\n\nSky: Renewal steps.'),
      limited.endsWith('Jane owns renewals.\n\nJane: Thanks.'),
    ],
    expected: [true, true, true, true, true],
  })
})

test('parseChatRecap separates the title from the summary and validates each independently', () => {
  const title = 'Atlas Pricing and Renewal Process'
  const text = '- Jane reviewed the renewal process.'
  assert({
    given: 'a heading and bullets, a bad title, a reply with no heading and a title alone',
    should: 'keep the usable parts without leaking the heading into the bullets',
    actual: [
      parseChatRecap(`# ${title}\n\n${text}`),
      parseChatRecap(`# Can you send more detail?\n${text}`),
      parseChatRecap(text),
      parseChatRecap(`# ${title}`),
      parseChatRecap('# Summary'),
      parseChatRecap('# [Atlas](https://example.com)'),
    ],
    expected: [
      { title, text },
      { title: undefined, text },
      { title: undefined, text },
      { title, text: undefined },
      undefined,
      undefined,
    ],
  })
})

test('cleanSummaryText - heading lines go, so the section cannot end early', () => {
  assert({
    given: 'a reply that opens with its own heading and carries a Conversation heading',
    should: 'keep only the prose',
    actual: cleanSummaryText('## Summary\n\nJane asked about Atlas.\n\n## Conversation\nSky answered.\n'),
    expected: 'Jane asked about Atlas.\n\nSky answered.',
  })

  assert({
    given: 'a bulleted reply',
    should: 'keep every bullet',
    actual: cleanSummaryText('- Sky drafted the Atlas plan.\n- Jane chose a May launch.\n'),
    expected: '- Sky drafted the Atlas plan.\n- Jane chose a May launch.',
  })

  assert({
    given: 'a reply of headings only',
    should: 'leave nothing to write',
    actual: cleanSummaryText('# Summary\n\n'),
    expected: undefined,
  })
})

test('summaryPrompt - names the speakers, and reads a branch opening as context only', () => {
  const own = summaryPrompt({ transcript: 'Jane: Plan the Atlas launch.', userLabel: 'Jane' })
  const branch = summaryPrompt({
    transcript: 'Jane: Now the board pack.',
    earlier: 'Jane: Help with the week.',
    userLabel: 'Jane',
  })
  assert({
    given: 'a chat of its own and a branch with an inherited opening',
    should: 'name Jane and Sky, and put the earlier conversation before the transcript for the branch only',
    actual: {
      names: own.includes('between Jane and Sky'),
      title: own.includes('Read the entire conversation before naming it') && own.includes('If the focus shifted'),
      ownEarlier: own.includes('<earlier>'),
      branchEarlierFirst: branch.includes('<earlier>') && branch.indexOf('<earlier>') < branch.indexOf('<transcript>'),
    },
    expected: { names: true, title: true, ownEarlier: false, branchEarlierFirst: true },
  })
})

test('writeChatSummary - nothing said, nothing to summarize', async () => {
  assert({
    given: 'a conversation with no text in it',
    should: 'abstain without calling a model',
    actual: await writeChatSummary({ turns: [{ role: 'user', content: '<!-- pasted -->' }], userLabel: 'Jane' }),
    expected: undefined,
  })
})
