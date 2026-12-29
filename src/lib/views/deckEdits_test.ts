import { assert, test } from '#test'
import { applyDeckEdits, moveSlideInEdits, setSlideNotesInEdits, toggleSlideHiddenInEdits } from './deckEdits.ts'

const sampleSlides = [
  { title: 'Cover', notesList: ['Open with Q1 frame.'] },
  { title: 'Revenue', notesList: ['Highlight 18% growth.'] },
  { title: 'Hiring', notesList: ['Walk through 2 Feb hires.'] },
]

test('applyDeckEdits reorders slides, overrides notes, appends new slides, and filters hidden slides safely', () => {
  const edits = {
    order: [2, 0],
    hidden: [0],
    notes: { '2': ['Custom speaker cue for hiring.', 'Pause for Q&A.'] },
  }

  const interactive = applyDeckEdits(sampleSlides, edits, { includeHidden: true })
  const stage = applyDeckEdits(sampleSlides, edits, { includeHidden: false })
  const allHidden = applyDeckEdits(sampleSlides, { hidden: [0, 1, 2] }, { includeHidden: false })

  assert({
    given: 'reordered, hidden, and note-edited deck metadata across interactive and stage modes',
    should: 'preserve order, append omitted source slides, hide only in stage/print, and never yield zero slides',
    actual: {
      interactiveOrder: interactive.map((s) => `${s.sourceIndex}:${s.title}:${s.hidden ? 'H' : 'V'}`),
      interactiveNotes0: interactive[0]?.notesList,
      stageOrder: stage.map((s) => `${s.sourceIndex}:${s.title}`),
      allHiddenFallbackCount: allHidden.length,
    },
    expected: {
      interactiveOrder: ['2:Hiring:V', '0:Cover:H', '1:Revenue:V'],
      interactiveNotes0: ['Custom speaker cue for hiring.', 'Pause for Q&A.'],
      stageOrder: ['2:Hiring', '1:Revenue'],
      allHiddenFallbackCount: 3,
    },
  })
})

test('moveSlideInEdits, toggleSlideHiddenInEdits, and setSlideNotesInEdits produce clean normalized edits', () => {
  const moved = moveSlideInEdits(undefined, [0, 1, 2], 0, 1)
  const movedBack = moveSlideInEdits(moved, [1, 0, 2], 1, 0)
  const hidden = toggleSlideHiddenInEdits(moved, 2)
  const unhidden = toggleSlideHiddenInEdits(hidden, 2)
  const noted = setSlideNotesInEdits(hidden, 1, ['  First point  ', '', 'Second point'])

  assert({
    given: 'sequential slide organization and note updates',
    should: 'normalize identity order away, toggle visibility cleanly, and trim note paragraphs',
    actual: {
      movedOrder: moved?.order,
      movedBack,
      hiddenList: hidden?.hidden,
      unhiddenList: unhidden?.hidden,
      notedFor1: noted?.notes?.['1'],
    },
    expected: {
      movedOrder: [1, 0, 2],
      movedBack: undefined,
      hiddenList: [2],
      unhiddenList: undefined,
      notedFor1: ['First point', 'Second point'],
    },
  })
})
