import { assert, test } from '#test'
import { prettyModel, PROVIDER_LABEL } from './modelName.ts'

test('prettyModel formats SubQ and GPT model ids cleanly and PROVIDER_LABEL names SubQ', () => {
  assert({
    given: 'SubQ, Claude, and GPT model ids',
    should: 'preserve SubQ and GPT capitalization and format dotted versions',
    actual: [
      prettyModel('subq-savant-1.4'),
      prettyModel('subq-snap-1.2'),
      prettyModel('gpt-6.1-sol'),
      prettyModel('claude-opus-5-5'),
      prettyModel('gemini-3.8-flash-tts'),
      PROVIDER_LABEL['subq'],
    ],
    expected: ['SubQ Savant 1.4', 'SubQ Snap 1.2', 'GPT 6.1 Sol', 'Claude Opus 5.5', 'Gemini 3.8 Flash TTS', 'SubQ'],
  })
})
