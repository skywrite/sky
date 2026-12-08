import { assert, test } from '#test'
import { PODCAST_VOICES_FEMALE } from '#universal/ai/podcastVoices.ts'
import { visibleVoices } from './podcastOrder.ts'

test('visibleVoices keeps selected host voices visible when collapsed without duplicates', () => {
  const collapsedDefault = visibleVoices(PODCAST_VOICES_FEMALE, ['Aoede'], false)
  const collapsedLate = visibleVoices(PODCAST_VOICES_FEMALE, ['Vindemiatrix'], false)
  const collapsedTwoLate = visibleVoices(PODCAST_VOICES_FEMALE, ['Gacrux', 'Vindemiatrix'], false)
  const expanded = visibleVoices(PODCAST_VOICES_FEMALE, ['Vindemiatrix'], true)
  assert({
    given: 'collapsed default, collapsed late selections, and expanded female voices',
    should: 'limit to 5 when collapsed while keeping active voices visible and show all 14 when expanded',
    actual: [
      collapsedDefault.map((voice) => voice.name),
      collapsedLate.map((voice) => voice.name),
      collapsedTwoLate.map((voice) => voice.name),
      expanded.length,
    ],
    expected: [
      ['Aoede', 'Kore', 'Zephyr', 'Sulafat', 'Leda'],
      ['Vindemiatrix', 'Aoede', 'Kore', 'Zephyr', 'Sulafat'],
      ['Gacrux', 'Vindemiatrix', 'Aoede', 'Kore', 'Zephyr'],
      14,
    ],
  })
})
