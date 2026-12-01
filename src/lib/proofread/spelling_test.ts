import { mkdtemp, readFile, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import {
  createSpelling,
  nameWords,
  type SpellingEngine,
  type SpellingFinding,
  type SpellingOptions,
  worthMarking,
} from './spelling.ts'

/** A scripted engine: it marks every "teh" and "Zephyrnet" it has not been taught, and remembers what it was taught. */
function scripted() {
  const taught: string[][] = []
  const known = new Set<string>()
  let starts = 0
  let lose: (() => void) | null = null
  const find = (text: string): SpellingFinding[] => {
    const found: SpellingFinding[] = []
    for (const match of text.matchAll(/teh|Zephyrnet|md|jane/g)) {
      if (!known.has(match[0]))
        found.push({ start: match.index, end: match.index + match[0].length, suggestions: ['the'] })
    }
    return found
  }
  const engine: SpellingEngine = {
    check: async (texts) => texts.map(find),
    addWords: async (words) => {
      taught.push(words)
      for (const word of words) known.add(word)
    },
    close: () => {},
  }
  return {
    taught,
    starts: () => starts,
    lose: () => lose?.(),
    start: async (lost: () => void) => {
      starts++
      known.clear()
      lose = lost
      return engine
    },
  }
}

async function withWordsFile(run: (file: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'proofread-spelling-'))
  try {
    await run(path.join(dir, 'state/proofread/words.json'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const options = (file: string, over: Partial<SpellingOptions> = {}): SpellingOptions => ({
  names: () => ['Jane Doe'],
  wordsFile: file,
  ...over,
})

test('nameWords - the words inside the notebook’s names', () => {
  assert({
    given: 'people, a hyphenated name with an apostrophe, a handle, and a project with a version',
    should: 'give each word once, keep the apostrophe inside a word, and drop single letters and digits',
    actual: nameWords(['Jane Doe', 'Sam O’Neil-Rivera', 'acme/jdoe', 'Atlas-V2 (beta)', 'Jane Roe']),
    expected: ['Jane', 'Doe', 'Sam', 'O’Neil', 'Rivera', 'acme', 'jdoe', 'Atlas', 'beta', 'Roe'],
  })
})

test('worthMarking - only prose words are marked', () => {
  const marked = (text: string, word: string) => {
    const start = text.indexOf(word)
    return worthMarking(text, { start, end: start + word.length })
  }
  assert({
    given: 'the pieces of things that are not words, and a plain misspelling',
    should: 'leave versions, capitals, file endings, paths, handles and tags alone, and mark the misspelling',
    actual: {
      version: marked('ship vz2 today', 'vz2'),
      capitals: marked('the QZX team', 'QZX'),
      fileEnding: marked('see notes.mdx for it', 'mdx'),
      fileName: marked('see notez.md for it', 'notez'),
      pathFolder: marked('in srcc/web today', 'srcc'),
      underscored: marked('the web_clientt folder', 'clientt'),
      handle: marked('cc @janee about it', 'janee'),
      tag: marked('filed under #topik', 'topik'),
      oneLetter: marked('w the team', 'w'),
      endOfSentence: marked('I need a pakage.', 'pakage'),
      misspelling: marked('I need a pakage today', 'pakage'),
    },
    expected: {
      version: false,
      capitals: false,
      fileEnding: false,
      fileName: false,
      pathFolder: false,
      underscored: false,
      handle: false,
      tag: false,
      oneLetter: false,
      endOfSentence: true,
      misspelling: true,
    },
  })
})

test('createSpelling - the engine starts on the first check and learns the notebook’s words', async () => {
  await withWordsFile(async (file) => {
    const engine = scripted()
    const spelling = createSpelling(options(file, { names: () => ['Zephyrnet Labs'], engine: engine.start }))
    const before = engine.starts()
    const found = await spelling.check(['teh plan for Zephyrnet', 'see notes.md'])
    const first = engine.taught[0] ?? []

    assert({
      given: 'a first check of two paragraphs, one naming an organization the notebook knows',
      should:
        'start the engine then, teach it everyday shorthand and the name, and mark only the misspelled prose word',
      actual: {
        startedBefore: before,
        startedAfter: engine.starts(),
        taughtShorthand: first.includes('ok'),
        taughtName: first.includes('Zephyrnet'),
        found,
      },
      expected: {
        startedBefore: 0,
        startedAfter: 1,
        taughtShorthand: true,
        taughtName: true,
        found: [[{ start: 0, end: 3, suggestions: ['the'] }], []],
      },
    })
  })
})

test('createSpelling - a word the person adds is kept, taught, and never added twice', async () => {
  await withWordsFile(async (file) => {
    const engine = scripted()
    const spelling = createSpelling(options(file, { engine: engine.start }))
    const before = await spelling.check(['ask Zephyrnet'])
    await spelling.addWord(' Zephyrnet ')
    await spelling.addWord('Zephyrnet')
    const after = await spelling.check(['ask Zephyrnet'])
    const saved = JSON.parse(await readFile(file, 'utf8')) as { words: string[] }
    const refusal = await spelling.addWord('two words').then(
      () => null,
      (error: Error) => error.message,
    )

    // A fresh service reads the saved words back before its first check.
    const restarted = scripted()
    const again = await createSpelling(options(file, { engine: restarted.start })).check(['ask Zephyrnet'])

    assert({
      given: 'a marked word added to the dictionary twice, then a phrase',
      should:
        'stop marking the word, save it once, refuse the phrase in plain words, and know the word after a restart',
      actual: {
        before: before[0]?.length,
        after: after[0]?.length,
        saved: saved.words,
        refusal,
        afterRestart: again[0]?.length,
      },
      expected: {
        before: 1,
        after: 0,
        saved: ['Zephyrnet'],
        refusal: '“two words” is not a single word, so it was not added to the dictionary.',
        afterRestart: 0,
      },
    })
  })
})

test('createSpelling - an engine that cannot start costs the marks, not the writing', async () => {
  await withWordsFile(async (file) => {
    let clock = 0
    let attempts = 0
    const engine = scripted()
    const spelling = createSpelling(
      options(file, {
        now: () => clock,
        engine: async (lost) => {
          attempts++
          if (attempts === 1) throw new Error('no engine')
          return engine.start(lost)
        },
      }),
    )
    const failed = await spelling.check(['teh plan'])
    const resting = await spelling.check(['teh plan'])
    clock += 61_000
    const recovered = await spelling.check(['teh plan'])

    assert({
      given: 'an engine that fails on its first start',
      should: 'answer with no findings, leave it alone for a minute, then start it again and mark as usual',
      actual: { failed, resting, attempts, recovered: recovered[0]?.length },
      expected: { failed: [[]], resting: [[]], attempts: 2, recovered: 1 },
    })
  })
})

test('createSpelling - new names are learned within minutes, and a lost engine is started again', async () => {
  await withWordsFile(async (file) => {
    let clock = 0
    let names = ['Jane Doe']
    const engine = scripted()
    const spelling = createSpelling(options(file, { now: () => clock, names: () => names, engine: engine.start }))
    await spelling.check(['hello'])
    names = ['Jane Doe', 'Zephyrnet Labs']
    const tooSoon = await spelling.check(['ask Zephyrnet'])
    clock += 5 * 60_000 + 1
    const learned = await spelling.check(['ask Zephyrnet'])
    const refresh = engine.taught.at(-1)

    engine.lose()
    const afterLoss = await spelling.check(['ask Zephyrnet'])

    assert({
      given: 'an organization added to the notebook after the engine started, then the engine’s thread ending',
      should:
        'teach only the new words once five minutes have passed, and teach everything again to a restarted engine',
      actual: {
        tooSoon: tooSoon[0]?.length,
        learned: learned[0]?.length,
        refresh,
        starts: engine.starts(),
        afterLoss: afterLoss[0]?.length,
      },
      expected: { tooSoon: 1, learned: 0, refresh: ['Zephyrnet', 'Labs'], starts: 2, afterLoss: 0 },
    })
  })
})

test(
  { name: 'createSpelling - Harper itself marks misspellings and offers the right word', timeout: 30_000 },
  async () => {
    await withWordsFile(async (file) => {
      const spelling = createSpelling(options(file, { names: () => ['Zephyrnet Labs'] }))
      const text = 'ok so we need a seperate calandar from Zephyrnet, see notes.md'
      const [found] = await spelling.check([text])
      const marked = (found ?? []).map((finding) => ({
        word: text.slice(finding.start, finding.end),
        suggestions: finding.suggestions,
      }))

      assert({
        given: 'a sentence with two misspellings, everyday shorthand, a known name and a file name',
        should: 'mark only the two misspellings, the intended word first among at most three suggestions each',
        actual: {
          words: marked.map((entry) => entry.word),
          firstFixes: marked.map((entry) => entry.suggestions[0]),
          atMostThree: marked.every((entry) => entry.suggestions.length <= 3),
        },
        expected: { words: ['seperate', 'calandar'], firstFixes: ['separate', 'calendar'], atMostThree: true },
      })
    })
  },
)
