import { assert, test } from '#test'
import type { Piece } from '../find.ts'
import { menuPlace, onMark, overlaps, proseOf, withoutWordBeingTyped } from './text.ts'

const piece = (at: number, length: number): Piece => ({ at, length, source: at, afterEscape: false })

test('proseOf - what is not prose is blanked, and every offset stays where it was', () => {
  const text = 'Run bun instal and read the dcos today'
  const pieces = [piece(0, 4), piece(4, 10), piece(14, 10), piece(24, 8), piece(32, 6)]

  assert({
    given: 'a block whose second piece is inline code and fourth is a link’s words',
    should:
      'send the prose with those stretches as spaces for spelling and as a visible filler for grammar, the same length as the block',
    actual: {
      spelling: proseOf(text, pieces, [false, true, false, true, false]),
      grammar: proseOf(text, pieces, [false, true, false, true, false], '█'),
    },
    expected: {
      spelling: 'Run            and read          today',
      grammar: 'Run ██████████ and read ████████ today',
    },
  })
})

test('overlaps - two stretches share a character or they do not', () => {
  assert({
    given: 'a word, the same word, one that starts where it ends, and one that crosses its end',
    should: 'call only the same word and the crossing one overlapping',
    actual: {
      same: overlaps({ start: 4, end: 9 }, { start: 4, end: 9 }),
      adjacent: overlaps({ start: 4, end: 9 }, { start: 9, end: 12 }),
      crossing: overlaps({ start: 4, end: 9 }, { start: 7, end: 12 }),
    },
    expected: { same: true, adjacent: false, crossing: true },
  })
})

test('withoutWordBeingTyped - the word that ends at the typing caret waits', () => {
  const findings = [
    { start: 0, end: 4, suggestions: ['This'] },
    { start: 10, end: 14, suggestions: ['that'] },
  ]

  assert({
    given: 'two misspellings, the caret having just typed the second',
    should: 'hold back the one being written, and show both when nobody is typing',
    actual: {
      typing: withoutWordBeingTyped(findings, 14).map((finding) => finding.start),
      resting: withoutWordBeingTyped(findings, null).map((finding) => finding.start),
    },
    expected: { typing: [0], resting: [0, 10] },
  })
})

test('onMark - a click counts when it lands on one of the word’s boxes', () => {
  const boxes = [
    { left: 100, right: 160, top: 40, bottom: 60 },
    { left: 20, right: 50, top: 64, bottom: 84 },
  ]

  assert({
    given: 'a marked word that wraps onto a second line',
    should: 'count a click on either line or a hair outside, and not one in the gap beside it',
    actual: {
      firstLine: onMark(boxes, 130, 50),
      secondLine: onMark(boxes, 30, 70),
      hairOutside: onMark(boxes, 161, 50),
      beside: onMark(boxes, 80, 70),
    },
    expected: { firstLine: true, secondLine: true, hairOutside: true, beside: false },
  })
})

test('menuPlace - the menu sits under its word and stays on the page', () => {
  const menu = { width: 200, height: 150 }
  const page = { width: 800, height: 600 }

  assert({
    given: 'a word mid-page, one at the right edge, and one on the last line',
    should: 'go under the word, slide left to stay on the page, and go above when there is no room below',
    actual: {
      midPage: menuPlace({ left: 300, top: 100, bottom: 120 }, menu, page),
      rightEdge: menuPlace({ left: 760, top: 100, bottom: 120 }, menu, page),
      lastLine: menuPlace({ left: 300, top: 560, bottom: 580 }, menu, page),
    },
    expected: {
      midPage: { left: 300, top: 126 },
      rightEdge: { left: 592, top: 126 },
      lastLine: { left: 300, top: 404 },
    },
  })
})
