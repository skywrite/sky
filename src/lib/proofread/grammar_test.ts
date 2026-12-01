import { assert, test } from '#test'
import { createGrammar, worthOffering } from './grammar.ts'

/** A scripted model: it answers each paragraph with the text given for it, and records what it was asked. */
function scripted(answers: Record<string, string | Error>) {
  const prompts: string[] = []
  return {
    prompts,
    ask: async (prompt: string) => {
      prompts.push(prompt)
      const text = prompt.slice(prompt.lastIndexOf('Text:\n') + 'Text:\n'.length).trim()
      const answer = answers[text]
      if (answer instanceof Error) throw answer
      return answer ?? text
    },
  }
}

const fixed = (text: string, fixes: Array<{ start: number; end: number; replacement: string }> | null) =>
  fixes?.map((fix) => `${text.slice(fix.start, fix.end)} → ${fix.replacement}`) ?? null

test('createGrammar - the corrected paragraph comes back as fixes to take one at a time', async () => {
  const text = 'The team have not send the report, and its to long.'
  const model = scripted({ [text]: "The team has not sent the report, and it's too long." })
  const fixes = await createGrammar({ ask: model.ask }).check(text)

  assert({
    given: 'a paragraph the model corrects in four words',
    should: 'send the paragraph under the prompt’s Text heading and give back one fix per word',
    actual: {
      asked: model.prompts.length,
      endsWithText: model.prompts[0]?.trimEnd().endsWith(text),
      fixes: fixed(text, fixes),
    },
    expected: {
      asked: 1,
      endsWithText: true,
      fixes: ['have → has', 'send → sent', 'its → it’s'.replace('’', "'"), 'to → too'],
    },
  })
})

test('createGrammar - a model that is down, slow or wordy costs the marks, not the writing', async () => {
  const down = 'Their going to the launch.'
  const fenced = 'We was ready.'
  const model = scripted({ [down]: new Error('The operation timed out.'), [fenced]: '```\nWe were ready.\n```' })
  const grammar = createGrammar({ ask: model.ask })
  const long = 'word '.repeat(500)

  assert({
    given:
      'a model that fails, a paragraph past the size a pause should send, an empty one, and an answer in a code fence',
    should: 'say the first two were skipped, find nothing in the empty one without asking, and read through the fence',
    actual: {
      down: await grammar.check(down),
      long: await grammar.check(long),
      empty: await grammar.check('   '),
      fenced: fixed(fenced, await grammar.check(fenced)),
      asked: model.prompts.length,
    },
    expected: { down: null, long: null, empty: [], fenced: ['was → were'], asked: 2 },
  })
})

test('worthOffering - capitals alone and left-out stretches are not offered', () => {
  const text = 'see ███ and tell me if its ready'
  const fixes = [
    { start: 0, end: 3, replacement: 'See' },
    { start: 4, end: 7, replacement: 'the docs' },
    { start: 23, end: 26, replacement: "it's" },
  ]

  assert({
    given: 'a capitalized first word, a change to what the page left out, and a real fix',
    should: 'keep only the real fix',
    actual: fixed(text, worthOffering(text, fixes)),
    expected: ["its → it's"],
  })
})
