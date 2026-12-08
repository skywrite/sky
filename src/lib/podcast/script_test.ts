import { assert, test } from '#test'
import {
  EPISODE_WORDS_MAX,
  minutesOf,
  parsePodcastScript,
  PART_WORDS_MAX,
  PodcastScriptError,
  spokenWords,
} from './script.ts'

/** Why a script is refused, or '' when it is read. */
function refusal(source: string): string {
  try {
    parsePodcastScript(source)
    return ''
  } catch (error) {
    return error instanceof PodcastScriptError ? error.message : `unexpected: ${(error as Error).message}`
  }
}

/** A turn of this many spoken words. */
const turnOf = (host: 'A' | 'B', words: number) => `${host}: ${Array.from({ length: words }, () => 'word').join(' ')}`

test('podcast script - turns, parts and delivery notes are read as written', () => {
  const script = parsePodcastScript(
    [
      '# The week in one line',
      'A: Okay, so. The week in one line?',
      'B: One line. <short pause> Atlas shipped.',
      '',
      '## What slipped',
      "A (amused): <laugh> That's honest.",
      'B: The budget review.   Second week in a row.',
    ].join('\n'),
  )
  assert({
    given: 'two headed parts of two turns each',
    should: 'keep each part with its heading and its turns in order',
    actual: script.parts.map((part) => [part.title, part.turns.map((turn) => turn.host).join('')]),
    expected: [
      ['The week in one line', 'AB'],
      ['What slipped', 'AB'],
    ],
  })
  assert({
    given: 'a turn with a delivery note and a sound mark',
    should: 'keep the note apart from the words and leave the mark in the line for the voice',
    actual: script.parts[1]!.turns[0],
    expected: { host: 'A', style: 'amused', text: "<laugh> That's honest." },
  })
  assert({
    given: 'a turn with runs of spaces',
    should: 'read it as one spaced line',
    actual: script.parts[1]!.turns[1]!.text,
    expected: 'The budget review. Second week in a row.',
  })
  assert({
    given: 'sound marks among the words',
    should: 'count only what is spoken',
    actual: [script.parts[0]!.words, script.words],
    expected: [11, 21],
  })
})

test('podcast script - the forms a model reaches for are read the same', () => {
  const script = parsePodcastScript(
    ['**A:** First.', '**B**: Second.', '- a: Third.', 'B [dry]: Fourth.', '---', '__A__: Fifth.'].join('\n'),
  )
  assert({
    given: 'bold letters, a bullet, a small letter, a bracketed note and a rule between turns',
    should: 'read five plain turns',
    actual: script.parts[0]!.turns,
    expected: [
      { host: 'A', text: 'First.' },
      { host: 'B', text: 'Second.' },
      { host: 'A', text: 'Third.' },
      { host: 'B', style: 'dry', text: 'Fourth.' },
      { host: 'A', text: 'Fifth.' },
    ],
  })
})

test('podcast script - parts are named only where the script names them', () => {
  assert({
    given: 'a script with no headings',
    should: 'be one part with no name',
    actual: parsePodcastScript('A: One.\nB: Two.').parts.map((part) => part.title),
    expected: [''],
  })
  assert({
    given: 'turns before the first heading',
    should: 'name that lead-in, since the player lists every part',
    actual: parsePodcastScript('A: Hello.\n# Atlas\nB: It shipped.').parts.map((part) => part.title),
    expected: ['Opening', 'Atlas'],
  })
  assert({
    given: 'a heading with nothing under it',
    should: 'leave it out',
    actual: parsePodcastScript('# Empty\n# Atlas\nB: It shipped.').parts.map((part) => part.title),
    expected: ['Atlas'],
  })
  assert({
    given: 'a bold heading with closing marks',
    should: 'keep only its words',
    actual: parsePodcastScript('## **Atlas** ##\nB: It shipped.').parts[0]!.title,
    expected: 'Atlas',
  })
})

test('podcast script - a line the voices would read aloud by mistake is refused', () => {
  assert({
    given: 'a narrator line among the turns',
    should: 'name the line and say how a turn starts',
    actual: refusal('A: Hello.\nNarrator: Welcome back.\nB: Hi.'),
    expected:
      'Line 2 does not start with "A:" or "B:": "Narrator: Welcome back.". ' +
      'Put each turn on one line, starting with the host who says it; a line starting with # names a part.',
  })
  assert({
    given: 'a host with nothing to say',
    should: 'say which line',
    actual: refusal('A: Hello.\nB:'),
    expected: 'Line 2 names a host and gives them nothing to say.',
  })
  assert({
    given: 'only a heading',
    should: 'ask for turns',
    actual: refusal('# Atlas\n\n'),
    expected: 'The script has no turns. Write each turn on its own line, starting with "A:" or "B:".',
  })
  assert({
    given: 'a sentence of direction where a few words belong',
    should: 'ask for a shorter note',
    actual: refusal(`A (${'very '.repeat(20)}amused): Hello.`),
    expected: 'The delivery note on line 1 is too long. Keep it to a few words, such as "amused", or leave it out.',
  })
})

test('podcast script - a script too long to record says where to cut', () => {
  const longPart = ['# Atlas', turnOf('A', PART_WORDS_MAX), turnOf('B', 400)].join('\n')
  assert({
    given: 'one part longer than a single recording holds',
    should: 'name the part and ask for a heading',
    actual: refusal(longPart),
    expected:
      '"Atlas" is 1,600 words, about 10 minutes, with no break. ' +
      'A part can hold 1,200 words: add a # heading line where the subject changes.',
  })
  assert({
    given: 'a script with no headings that runs too long',
    should: 'say so of the script itself',
    actual: refusal([turnOf('A', PART_WORDS_MAX), turnOf('B', 400)].join('\n')).slice(0, 44),
    expected: 'The script is 1,600 words, about 10 minutes,',
  })
  const parts = Math.ceil(EPISODE_WORDS_MAX / 700) + 1
  const longEpisode = Array.from({ length: parts }, (_, index) => `# Part ${index + 1}\n${turnOf('A', 700)}`).join('\n')
  assert({
    given: 'parts that each fit and together run past an episode',
    should: 'give the whole length and the limit',
    actual: refusal(longEpisode),
    expected:
      'The script is 5,600 words, about 35 minutes. ' +
      'An episode can hold 4,800 words, about 30 minutes: cut it down, or make it two episodes.',
  })
  assert({
    given: 'a part exactly at the limit',
    should: 'be read',
    actual: refusal(turnOf('A', PART_WORDS_MAX)),
    expected: '',
  })
})

test('podcast script - words and minutes are counted as they will be heard', () => {
  assert({
    given: 'a line with a sound mark and the other host murmuring under it',
    should: 'count neither',
    actual: spokenWords('It is! <short pause> Five days |mm-hm| went to one launch.'),
    expected: 8,
  })
  assert({
    given: 'a few words and a few hundred',
    should: 'round to whole minutes and never say zero',
    actual: [minutesOf(20), minutesOf(700), minutesOf(1040)],
    expected: [1, 4, 7],
  })
})
