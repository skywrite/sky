import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import type { SpokenTurn } from '../chat/voiceTranscript.ts'
import { exchangeOf, logVoiceCall, matchPrepared, noteText } from './callLog.ts'

/** Turns as the browser sends them: Live's audio-clock times ride along with each turn. */
const timed = (who: SpokenTurn['who'], text: string, startMs: number, endMs: number) =>
  ({ who, text, startMs, endMs }) as SpokenTurn

test('an exchange is the last question before Sky last spoke, with how long Sky took to sound and to answer', () => {
  const turns = [
    timed('you', 'Hi Sky.', 0, 800),
    timed('sky', 'Hey.', 1200, 1500),
    timed('you', 'When is the Atlas launch?', 4000, 6000),
    timed('sky', 'One sec.', 6600, 7000),
    timed('sky', 'The Atlas launch is on April 1.', 10_200, 12_000),
    timed('you', 'okay', 13_000, 13_300),
  ]
  assert({
    given: 'a hello, a question answered after an acknowledgement, a trailing okay, and the same turns without times',
    should:
      'take the question and both of Sky turns after it, timing the first sound and the answer, or leave times out',
    actual: [
      exchangeOf(turns),
      exchangeOf(turns.map(({ who, text }) => ({ who, text }))),
      exchangeOf([{ who: 'sky', text: 'Hey.' }]),
    ],
    expected: [
      {
        question: 'When is the Atlas launch?',
        answer: 'One sec. The Atlas launch is on April 1.',
        firstSoundMs: 600,
        answerMs: 4200,
      },
      { question: 'When is the Atlas launch?', answer: 'One sec. The Atlas launch is on April 1.' },
      undefined,
    ],
  })
})

test('the nearest prepared question is the one sharing most of the shorter question words', () => {
  assert({
    given: 'a question asked against two prepared ones, and against none',
    should: 'score the closer one higher and name it, and find nothing in an empty list',
    actual: [
      matchPrepared('When is the Atlas launch?', ['Who is on the Widget-V2 team?', 'When does Atlas launch?']),
      matchPrepared('When is the Atlas launch?', []),
    ],
    expected: [{ question: 'When does Atlas launch?', score: 0.75 }, undefined],
  })
})

test('a note reads as its text whatever its kind, and each event is appended as one JSON line', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-voice-call-log-'))
  const file = path.join(dir, 'logs', 'voice-calls.jsonl')
  try {
    await logVoiceCall({ type: 'start', call: 'call-1', chat: 'atlas' }, file)
    await logVoiceCall({ type: 'end', call: 'call-1', why: 'ended' }, file)
    const lines = (await readFile(file, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert({
      given: 'the three kinds of note, and two events written to a log in a new folder',
      should: 'read each note as its text, and write each event on its own line with a timestamp',
      actual: {
        notes: [
          noteText({ type: 'session.thinking.append', content: 'Update at 3:41 PM.' }),
          noteText({ type: 'session.commentary.append', content: 'The research finished.' }),
          noteText({
            type: 'response.item.create',
            item: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Evidence.' }] },
          }),
        ],
        lines: lines.map(({ ts, ...rest }) => ({ ...rest, stamped: typeof ts === 'string' && ts.length > 0 })),
      },
      expected: {
        notes: ['Update at 3:41 PM.', 'The research finished.', 'Evidence.'],
        lines: [
          { type: 'start', call: 'call-1', chat: 'atlas', stamped: true },
          { type: 'end', call: 'call-1', why: 'ended', stamped: true },
        ],
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
