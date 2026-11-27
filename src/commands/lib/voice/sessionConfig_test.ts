import { assert, test } from '#test'
import {
  auditionSessionConfig,
  DEFAULT_VOICE,
  openingInstructions,
  preferredVoice,
  renderVoicePrompts,
  VOICE_GROUPS,
  VOICES,
  voiceSessionConfig,
} from './sessionConfig.ts'

const CLOCK = {
  notebookDate: '2026-01-27',
  notebookTime: '09:30',
  notebookTimezone: 'Europe/London',
  systemDate: '2026-01-27',
  systemTime: '09:30',
  systemTimezone: 'Europe/London',
}

test('voice config selects GPT-Live with Sol 6.1 Ultrafast at low effort, an immediate acknowledgement, and optional tool schemas', () => {
  const session = voiceSessionConfig({
    voice: 'marin',
    instructions: 'Be Sky.',
    backendInstructions: 'Use verified records.',
    tools: [
      {
        type: 'function',
        name: 'query_notebook',
        parameters: { type: 'object', properties: { type: { type: 'string' } } },
      },
    ],
  })
  assert({
    given: 'the browser voice configuration',
    should: 'use the requested models and keep processing out of the speech prompt',
    actual: session,
    expected: {
      model: 'gpt-live-1.1',
      instructions: 'Be Sky.',
      audio: { output: { voice: 'marin' } },
      store: false,
      delegation: {
        type: 'responses',
        acknowledgement_delay_ms: 0,
        responses: {
          model: 'gpt-6.1-sol',
          service_tier: 'ultrafast',
          reasoning: { effort: 'low' },
          text: { verbosity: 'low' },
          instructions: 'Use verified records.',
          parallel_tool_calls: true,
          tool_choice: 'auto',
          tools: [
            {
              type: 'function',
              name: 'query_notebook',
              parameters: { type: 'object', properties: { type: { type: 'string' } } },
              strict: false,
            },
          ],
        },
      },
    },
  })
})

test('voice config keeps the selected Sky voice and previews it without notebook or backend access', () => {
  const preview = auditionSessionConfig('ash')
  assert({
    given: 'voice preferences and an audition',
    should: 'honor the selection, retain the default, and use a tool-free Live preview',
    actual: [
      DEFAULT_VOICE,
      preferredVoice('ash'),
      preferredVoice('unknown'),
      preview.model,
      preview.audio?.output?.voice,
      preview.delegation,
      preview.store,
    ],
    expected: ['marin', 'ash', 'marin', 'gpt-live-1.1', 'ash', { type: 'client' }, false],
  })
  assert({
    given: 'the voice groups',
    should: 'cover each offered voice once',
    actual: [...VOICE_GROUPS.male, ...VOICE_GROUPS.female].toSorted(),
    expected: [...VOICES].toSorted(),
  })
})

test('voice prompts retain evidence and action rules in the backend while Live receives conversation policy', async () => {
  const evidence = 'Jane Doe prefers a short explanation. Atlas <beta> is awaiting review; current status is unknown.'
  const calendar = 'Synthetic appointment at 10:00.'
  const prompts = await renderVoicePrompts({ ...CLOCK, notebookContext: evidence, calendar })
  assert({
    given: 'a bounded notebook snapshot and calendar',
    should: 'preserve source text and clocks in the backend without crowding the live prompt',
    actual: [
      prompts.askPrompt.includes(evidence),
      prompts.askPrompt.includes(calendar),
      prompts.askPrompt.includes('2026-01-27 09:30 (Europe/London)'),
      prompts.instructions.includes(evidence),
      prompts.instructions.includes(calendar),
      /{{/.test(prompts.askPrompt + prompts.instructions),
    ],
    expected: [true, true, true, false, false, false],
  })
  assert({
    given: 'task procedures and delegation policy',
    should: 'retain confirmation, sent-mail checks, source limits, and conversational interruptions',
    actual: [
      prompts.askPrompt.includes('confirm_action'),
      prompts.askPrompt.includes('in:sent'),
      prompts.askPrompt.includes('past output'),
      prompts.askPrompt.includes('private notebook'),
      prompts.askPrompt.includes('calendar_schedule'),
      prompts.instructions.includes('## Interruption policy'),
      prompts.instructions.includes('correction, confirmation, cancellation'),
      /Sonny|Sunny|invite_sonny|research_together/.test(prompts.askPrompt + prompts.instructions),
    ],
    expected: [true, true, true, true, true, true, true, false],
  })
})

test('the speaking prompt carries the short page and the rules for answering from it; the backend gets speed rules', async () => {
  const page = 'Now:\nIt is Tuesday, January 27, 2026, 9:30 AM (Europe/London), when this call started.'
  const prompts = await renderVoicePrompts({ ...CLOCK, page })
  const without = await renderVoicePrompts(CLOCK)
  assert({
    given: 'a page of what Sky knows, and no page',
    should:
      'put the page and its rules in the speaking prompt only when there is one, and tell the backend to look up before researching',
    actual: [
      prompts.instructions.includes(`## What you know right now\n\n${page}`),
      prompts.instructions.includes('Answer from this page when it holds the answer'),
      prompts.askPrompt.includes(page),
      without.instructions.includes('## What you know right now'),
      prompts.instructions.includes('One sec.'),
      prompts.instructions.includes('wait quietly without a preamble'),
      prompts.askPrompt.includes('search_notebook'),
      prompts.askPrompt.includes('only when the user asks you to dig in'),
      prompts.instructions.includes('The user asks what to prioritize or focus on today or this week'),
      prompts.askPrompt.includes(
        'a request to look something up ("look up X", "what do we know about Y") goes to ai_research: in voice it starts with search_notebook',
      ),
      prompts.instructions.includes('If the call ends first, the findings go to this chat while it is still open'),
      prompts.instructions.includes(
        'Notes that begin "Ready if asked" hold answers to questions the user may ask next',
      ),
      prompts.askPrompt.includes('call stop_research'),
      prompts.askPrompt.includes('call current_time for anything that depends on the time now'),
    ],
    expected: [true, true, false, false, true, false, true, true, true, true, true, true, true, true],
  })
})

test('the opening cue is short and an existing chat does not restart earlier tasks', () => {
  assert({
    given: 'a new or continuing conversation',
    should: 'supply a short greeting cue without replacing the session prompt',
    actual: [
      openingInstructions('Hey Jane.').includes('"Hey Jane."'),
      openingInstructions('Hey Jane.', true).includes('Do not repeat earlier replies or start earlier tasks again.'),
    ],
    expected: [true, true],
  })
})

test('anything about the user\'s life the page does not hold is handed off, never answered with "I don\'t know"', async () => {
  const prompts = await renderVoicePrompts({ ...CLOCK, page: 'Now:\nIt is Tuesday.' })
  assert({
    given: 'the speaking prompt with a page',
    should:
      "delegate private context and questions about the user's people, memories and past, and forbid saying it does not know without asking",
    actual: [
      prompts.instructions.includes(
        'The request needs these capabilities, private context, current facts, or careful reasoning.',
      ),
      prompts.instructions.includes(
        'The user asks about their own life: someone in it (family and friends included), a memory, a past event',
      ),
      prompts.instructions.includes(
        "Never tell the user you don't know, don't have, or can't remember something about them",
      ),
      prompts.instructions.includes('never make up a memory or story in its place'),
    ],
    expected: [true, true, true, true],
  })
})

test('the opening cue can carry one heads-up, said once right after the hello', () => {
  const headsUp = 'Jane Doe has been waiting 2 days for your reply on Gmail.'
  assert({
    given: 'a heads-up for a new call and for a chat switched to voice',
    should: 'say it in one short sentence after the hello or the acknowledgement, then listen',
    actual: [openingInstructions('Hey Jane.', false, headsUp), openingInstructions('Hey Jane.', true, headsUp)],
    expected: [
      `The audio is ready. Immediately greet the user by saying exactly "Hey Jane.". Then, in one short sentence, tell them: "${headsUp}" Then pause and listen.`,
      `The audio is ready. The user switched this existing chat to voice. Briefly acknowledge that you are listening. Then, in one short sentence, tell them: "${headsUp}" Then pause. Do not repeat earlier replies or start earlier tasks again.`,
    ],
  })
})
