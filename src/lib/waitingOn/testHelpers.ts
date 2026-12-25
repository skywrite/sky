import type { Batch } from './batches.ts'
import type { Line, Talk } from './evidence.ts'
import type { Reading } from './read.ts'
import type { Step, WaitingItem } from './types.ts'

const place = {
  via: 'Slack',
  oneToOne: true,
  target: { medium: 'Slack' as const, link: 'https://example.slack.com/archives/D111/p1767776100000100' },
}

export const step = (kind: Step['kind'], at: string, by: string | null, words?: string): Step => ({
  kind,
  at,
  by,
  ...(words ? { words, source: 'Slack', talk: 'Slack:dm:D111' } : {}),
})

/** The signed NDA, asked for on Wednesday 7 January 2026 and promised for Friday. */
export const owed = (over: Partial<WaitingItem> = {}): WaitingItem => ({
  id: '2026-01-07_0915_Jane-Doe-the-signed-NDA',
  who: 'Jane Doe',
  what: 'the signed NDA',
  line: '{who} is sending you the signed NDA.',
  late: '{who} hasn’t sent the signed NDA.',
  state: 'open',
  weight: 'normal',
  due: '2026-01-09',
  check: null,
  hold: null,
  place,
  steps: [
    step('asked', '2026-01-07 09:15', null, 'Can you get the NDA signed this week?'),
    step('promised', '2026-01-07 09:40', 'Jane Doe', 'Yes, you will have it by Friday.'),
  ],
  ...over,
})

export const line = (at: string, who: string, words: string, over: Partial<Line> = {}): Line => ({
  key: `${at} ${who}`,
  at,
  who,
  mine: who === 'Sam Owner',
  words,
  ...over,
})

export const talk = (lines: Line[], over: Partial<Talk> = {}): Talk => ({
  id: 'Slack:dm:D111',
  source: 'Slack',
  about: 'direct message',
  person: 'Jane Doe',
  place,
  lines,
  ...over,
})

/** Every line of these conversations is new. The first is `m1`. */
export function batchOf(...talks: Talk[]): Batch {
  let at = 0
  return {
    through:
      talks
        .flatMap(({ lines }) => lines.map((each) => each.at))
        .sort()
        .at(-1) ?? '2026-01-07 12:00',
    talks: talks.map((each) => ({
      talk: each,
      earlier: [],
      fresh: each.lines.map((said) => ({ ref: `m${++at}`, talk: each, line: said })),
    })),
  }
}

type Added = Reading['add'][number]
type Changed = Reading['change'][number]

export const added = (over: Partial<Added> = {}): Added => ({
  who: 'Jane Doe',
  what: 'the signed NDA',
  state: 'open',
  weight: 'normal',
  line: '{who} is sending you the signed NDA.',
  late: '{who} hasn’t sent the signed NDA.',
  due: null,
  check: null,
  said: [{ message: 'm1', kind: 'asked', quote: 'Can you get the NDA signed' }],
  ...over,
})

export const changed = (over: Partial<Changed> = {}): Changed => ({
  id: 'w1',
  state: 'open',
  weight: 'normal',
  line: '{who} is sending you the signed NDA.',
  late: '{who} hasn’t sent the signed NDA.',
  due: '2026-01-09',
  check: null,
  why: null,
  said: [],
  ...over,
})
