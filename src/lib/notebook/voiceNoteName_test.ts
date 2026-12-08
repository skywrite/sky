import { assert, test } from '#test'
import { voiceNoteFileName, voiceNoteSummary } from './voiceNoteName.ts'

test({ name: 'voice note name - a quick model names the note by what was said' }, async () => {
  const asked: string[] = []
  const summary = await voiceNoteSummary('Thank you.\nOne more thing: Priya wants ten minutes tomorrow.', {
    generate: async (transcript) => {
      asked.push(transcript)
      return 'Priya wants ten minutes tomorrow'
    },
  })

  assert({
    given: 'a transcript broken across lines and a model that answers with a few words',
    should: 'hand the model the words on one line and keep its answer, capitals and all, as the name',
    actual: [asked, summary],
    expected: [['Thank you. One more thing: Priya wants ten minutes tomorrow.'], 'Priya-wants-ten-minutes-tomorrow'],
  })
})

test({ name: 'voice note name - a note is still named when the model cannot name it' }, async () => {
  const transcript = 'Quick thing about Friday. My last day at the old job runs long, so I will be late.'
  const failing = await voiceNoteSummary(transcript, {
    generate: async () => {
      throw new Error('no connection')
    },
  })
  const rambling = await voiceNoteSummary(transcript, {
    generate: async () => 'Here is a name for the note:\nFriday plans',
  })
  const terse = await voiceNoteSummary('Noted.', { generate: async () => 'Ok' })

  assert({
    given: 'a model that fails, one that answers with more than a name, and a note of one word',
    should: 'name each note by its own opening words',
    actual: [failing, rambling, terse],
    expected: ['Quick-thing-about-Friday-My-last-day', 'Quick-thing-about-Friday-My-last-day', 'Noted'],
  })
  assert({
    given: 'a transcript with no words in it',
    should: 'offer no name, so the note keeps the name it arrived with',
    actual: await voiceNoteSummary('  \n ', { generate: async () => 'A name for nothing at all' }),
    expected: undefined,
  })
})

test({ name: 'voice note name - a long or quoted answer is cut to a name, not thrown away' }, async () => {
  const long = await voiceNoteSummary('Words.', {
    generate: async () =>
      '"Atlas launch moves to Thursday so the rollback test can finish and the board hears tonight."',
  })

  assert({
    given: 'an answer in quotes that runs past nine words',
    should: 'keep its first nine words without the quotes',
    actual: long,
    expected: 'Atlas-launch-moves-to-Thursday-so-the-rollback-test',
  })
})

test({ name: 'voice note name - the file is the day and time it was sent, then what it says' }, () => {
  assert({
    given: 'a time to the second, and a time to the minute',
    should: 'write six digits for the time either way',
    actual: [
      voiceNoteFileName('2026-03-10', '16:42:07', 'Launch-moves-to-Thursday', '.m4a'),
      voiceNoteFileName('2026-03-10', '08:05', 'We-are-live', '.caf'),
    ],
    expected: ['2026-03-10_164207_Launch-moves-to-Thursday.m4a', '2026-03-10_080500_We-are-live.caf'],
  })
})
