import type { Grammar } from '#lib/proofread/grammar.ts'
import type { Spelling } from '#lib/proofread/spelling.ts'
import type { ProofreadConfig } from '#shared/config/types.ts'
import { assert, test } from '#test'
import { createProofreadRoutes } from './mod.ts'

function host(over: Partial<Spelling> = {}, grammar: Grammar = { check: async () => [] }) {
  const added: string[] = []
  const spelling: Spelling = {
    check: async (texts) =>
      texts.map((text) => (text.includes('teh') ? [{ start: 0, end: 3, suggestions: ['the'] }] : [])),
    addWord: async (word) => {
      added.push(word)
    },
    ...over,
  }
  return { app: createProofreadRoutes({ spelling, grammar }), added }
}

const post = (app: ReturnType<typeof createProofreadRoutes>, url: string, body: unknown) =>
  app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

test('proofread routes - spelling answers one list of findings per paragraph', async () => {
  const { app } = host()
  const response = await post(app, '/spelling', { texts: ['teh plan', 'the plan'] })

  assert({
    given: 'two paragraphs, the first with a misspelling',
    should: 'answer 200 with the findings of each, in order',
    actual: { status: response.status, body: await response.json() },
    expected: { status: 200, body: { findings: [[{ start: 0, end: 3, suggestions: ['the'] }], []] } },
  })
})

test('proofread routes - a request that is not a list of paragraphs is refused in plain words', async () => {
  const { app } = host()
  const notAList = await post(app, '/spelling', { texts: 'teh plan' })
  const tooMany = await post(app, '/spelling', { texts: Array.from({ length: 501 }, () => 'a') })
  const tooLong = await post(app, '/spelling', { texts: ['a'.repeat(10_001)] })

  assert({
    given: 'a single string, 501 paragraphs, and a paragraph of 10,001 characters',
    should: 'answer 400 each time, saying what the route takes',
    actual: {
      notAList: [notAList.status, ((await notAList.json()) as { message: string }).message],
      tooMany: [tooMany.status, ((await tooMany.json()) as { message: string }).message],
      tooLong: tooLong.status,
    },
    expected: {
      notAList: [400, 'Send the paragraphs to check as a list of texts.'],
      tooMany: [400, 'Spelling is checked 500 paragraphs at a time, each up to 10000 characters.'],
      tooLong: 400,
    },
  })
})

test('proofread routes - a word is added to the dictionary, and a refusal carries its reason', async () => {
  const { app, added } = host()
  const ok = await post(app, '/words', { word: 'Zephyrnet' })
  const missing = await post(app, '/words', {})
  const refusing = host({
    addWord: async (word) => {
      throw new Error(`“${word}” is not a single word, so it was not added to the dictionary.`)
    },
  })
  const refused = await post(refusing.app, '/words', { word: 'two words' })

  assert({
    given: 'a word, a request with no word, and a phrase the dictionary refuses',
    should: 'add the word, and answer 400 with the reason for the other two',
    actual: {
      ok: [ok.status, await ok.json()],
      added,
      missing: [missing.status, ((await missing.json()) as { message: string }).message],
      refused: [refused.status, ((await refused.json()) as { message: string }).message],
    },
    expected: {
      ok: [200, { ok: true }],
      added: ['Zephyrnet'],
      missing: [400, 'Send the word to add.'],
      refused: [400, '“two words” is not a single word, so it was not added to the dictionary.'],
    },
  })
})

test('proofread routes - grammar answers the fixes for one paragraph, and says when the check was skipped', async () => {
  const checked = host(
    {},
    { check: async (text) => (text.includes('was') ? [{ start: 3, end: 6, replacement: 'were' }] : []) },
  )
  const skipped = host({}, { check: async () => null })
  const fixes = await post(checked.app, '/grammar', { text: 'We was ready.' })
  const clean = await post(checked.app, '/grammar', { text: 'We were ready.' })
  const down = await post(skipped.app, '/grammar', { text: 'We was ready.' })
  const notText = await post(checked.app, '/grammar', { text: ['We was ready.'] })

  assert({
    given: 'a paragraph with a slip, a clean one, a model that is down, and a request that is not text',
    should: 'answer the fix, an empty list, an empty list marked skipped, and a 400 saying what the route takes',
    actual: {
      fixes: await fixes.json(),
      clean: await clean.json(),
      down: await down.json(),
      notText: [notText.status, ((await notText.json()) as { message: string }).message],
    },
    expected: {
      fixes: { fixes: [{ start: 3, end: 6, replacement: 'were' }] },
      clean: { fixes: [] },
      down: { fixes: [], skipped: true },
      notText: [400, 'Send the paragraph to check as text.'],
    },
  })
})

test('proofread routes - a check switched off in Settings asks no engine and no model', async () => {
  const asked: string[] = []
  const switches: ProofreadConfig = { spelling: false, grammar: false }
  const app = createProofreadRoutes({
    spelling: {
      check: async (texts) => {
        asked.push('spelling')
        return texts.map(() => [{ start: 0, end: 3, suggestions: ['the'] }])
      },
      addWord: async () => {},
    },
    grammar: {
      check: async () => {
        asked.push('grammar')
        return [{ start: 3, end: 6, replacement: 'were' }]
      },
    },
    settings: () => switches,
  })
  const off = {
    switches: await (await app.request('/settings')).json(),
    spelling: await (await post(app, '/spelling', { texts: ['teh plan'] })).json(),
    grammar: await (await post(app, '/grammar', { text: 'We was ready.' })).json(),
    asked: [...asked],
  }
  switches.spelling = true
  switches.grammar = true
  const on = {
    switches: await (await app.request('/settings')).json(),
    spelling: await (await post(app, '/spelling', { texts: ['teh plan'] })).json(),
    grammar: await (await post(app, '/grammar', { text: 'We was ready.' })).json(),
    asked: [...asked],
  }

  assert({
    given: 'both switches off, then both on, the routes reading them live',
    should: 'answer empty without asking while off, say so to the page, and check as usual once on',
    actual: { off, on },
    expected: {
      off: {
        switches: { spelling: false, grammar: false },
        spelling: { findings: [[]] },
        grammar: { fixes: [], skipped: true },
        asked: [],
      },
      on: {
        switches: { spelling: true, grammar: true },
        spelling: { findings: [[{ start: 0, end: 3, suggestions: ['the'] }]] },
        grammar: { fixes: [{ start: 3, end: 6, replacement: 'were' }] },
        asked: ['spelling', 'grammar'],
      },
    },
  })
})
