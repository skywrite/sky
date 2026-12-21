import { assert, test } from '#test'
import { subtitle } from './subtitle.ts'

test('subtitle', () => {
  const of = (name: string, summary: string) => subtitle({ names: [name], bytes: 5000, selection: false, summary })
  assert({
    given: 'one file whose name and title already say what kind it is',
    should: 'keep its name, its size and what the kind does not say',
    actual: [
      of('atlas.srt', 'Transcript · 3 minutes · 3 turns'),
      of('atlas.vtt', 'Zoom transcript · 47 minutes · 3 turns'),
      of('atlas.mp4', 'Video recording · 6 minutes'),
      of('atlas.png', 'Image · 1200 × 2400'),
      of('atlas.png', 'Image'),
    ],
    expected: [
      'atlas.srt · 5 KB · 3 minutes · 3 turns',
      'atlas.vtt · 5 KB · 47 minutes · 3 turns',
      'atlas.mp4 · 5 KB · 6 minutes',
      'atlas.png · 5 KB · 1200 × 2400',
      'atlas.png · 5 KB',
    ],
  })
  assert({
    given: 'one file whose summary says more than its name',
    should: 'keep the whole summary',
    actual: [of('memo.m4a', 'Voice memo · 7 minutes'), of('atlas.pdf', 'PDF document')],
    expected: ['memo.m4a · 5 KB · Voice memo · 7 minutes', 'atlas.pdf · 5 KB · PDF document'],
  })
  assert({
    given: 'several files, before and after they are read',
    should: 'count them rather than name one',
    actual: ['', '4 images', '3 audio turns → 1 message'].map((summary) =>
      subtitle({ names: ['a', 'b', 'c'], bytes: 2 * 1024 * 1024, selection: false, summary }),
    ),
    expected: ['3 files · 2.0 MB', '4 images · 2.0 MB', '3 audio turns → 1 message · 2.0 MB'],
  })
  assert({
    given: 'text dragged onto the day',
    should: 'say so in place of a name',
    actual: subtitle({ names: ['dropped.txt'], bytes: 900, selection: true, summary: 'Text · 4 lines' }),
    expected: 'Dropped text · 1 KB · 4 lines',
  })
})
