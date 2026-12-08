import { renderPlanBody } from '#lib/weekPlan/document.ts'
import type { ProposeResult } from '#lib/weekPlan/types.ts'
import { assert, test } from '#test'
import { parseDocument } from '../editor/wysiwyg/parser.ts'
import { serializeDocument } from '../editor/wysiwyg/serializer.ts'
import {
  addGoal,
  addPriority,
  choicesKey,
  composeInput,
  emptyFlow,
  moveGoal,
  movePriority,
  originWords,
  removeGoal,
  removePriority,
  renameGoal,
  renamePriority,
  restoreFlow,
  restorePriority,
  started,
  toggleGoal,
  weekWords,
  withProposal,
} from './planFlow.ts'

const PROPOSAL: ProposeResult = {
  proposal: {
    priorities: [
      { text: 'Atlas launch readiness', why: 'The date is fixed.', origin: 'kept' },
      { text: 'Hire the ops lead', why: 'The team is stretched.', origin: 'new' },
    ],
    dropped: [{ text: 'Close the Q4 books', why: 'The quarter closed.' }],
    goals: [
      {
        category: 'Professional',
        text: 'Sign off the Atlas checklist',
        stamp: 'Due Thursday',
        why: 'The launch depends on it.',
        pick: true,
      },
      {
        category: 'Professional',
        text: 'Decide whether to renew the lease',
        stamp: 'Open decision',
        why: '',
        pick: false,
      },
      { category: 'Personal', text: 'Walk on five mornings', stamp: 'Streak', why: 'Four so far.', pick: true },
    ],
  },
  read: ['Last week’s summary'],
  stackFrom: '2031-W06',
}

test('plan flow - Sky’s proposal becomes the lists, with what it would keep already ticked', () => {
  const state = withProposal(emptyFlow(), PROPOSAL, false)
  assert({
    given: 'a first proposal',
    should: 'show both lists, the lines left out, and where the order came from',
    actual: {
      ready: state.ready,
      step: state.step,
      priorities: state.priorities.map((p) => `${p.text} (${originWords(p, state.stackFrom)})`),
      leftOut: state.leftOut.map((p) => p.text),
      picked: state.goals.filter((g) => g.picked).map((g) => g.text),
      ids: new Set([...state.priorities, ...state.leftOut, ...state.goals].map((line) => line.id)).size,
      started: [started(emptyFlow()), started(state)],
    },
    expected: {
      ready: true,
      step: 'priorities',
      priorities: ['Atlas launch readiness (Kept from week 6)', 'Hire the ops lead (New)'],
      leftOut: ['Close the Q4 books'],
      picked: ['Sign off the Atlas checklist', 'Walk on five mornings'],
      ids: 6,
      started: [false, true],
    },
  })
})

test('plan flow - the order is the person’s to change', () => {
  let state = withProposal(emptyFlow(), PROPOSAL, false)
  state = addPriority(state, '  Rest \n on Sunday ')
  state = addPriority(state, '   ')
  state = movePriority(state, state.priorities[2].id, 1)
  state = movePriority(state, state.priorities[0].id, -1)
  state = movePriority(state, state.priorities[0].id, 9)
  state = renamePriority(state, state.priorities[0].id, 'Atlas ships on time')
  state = renamePriority(state, state.priorities[0].id, '  ')
  state = removePriority(state, state.priorities[2].id)
  state = restorePriority(state, state.leftOut[0].id)
  assert({
    given:
      'a line added, an empty one ignored, a move up, two moves off the list, a rename, a removal and a line put back',
    should: 'keep the order as changed, mark the added line as the person’s, and empty the left-out list',
    actual: [state.priorities.map((p) => `${p.text} (${originWords(p, state.stackFrom)})`), state.leftOut.length],
    expected: [
      ['Atlas ships on time (Kept from week 6)', 'Rest on Sunday (Yours)', 'Close the Q4 books (Kept from week 6)'],
      0,
    ],
  })
})

test('plan flow - only ticked goals reach the plan, and a typed goal is marked as typed', () => {
  let state = withProposal(emptyFlow(), PROPOSAL, false)
  state = toggleGoal(state, state.goals[0].id)
  state = toggleGoal(state, state.goals[1].id)
  state = addGoal(state, 'Professional', 'call the auditors')
  state = addGoal(state, 'Personal', 'dentist')
  state = removeGoal(state, state.goals.at(-1)!.id)
  state = { ...state, direction: '  Keep Friday light. ' }
  const input = composeInput(state)
  assert({
    given: 'one goal unticked, one ticked, one typed and kept, one typed and removed, and a direction',
    should: 'write from exactly the ticked lines, in order, with the direction trimmed',
    actual: input,
    expected: {
      priorities: [
        { text: 'Atlas launch readiness', why: 'The date is fixed.' },
        { text: 'Hire the ops lead', why: 'The team is stretched.' },
      ],
      goals: [
        { category: 'Professional', text: 'Decide whether to renew the lease', why: '', own: false },
        { category: 'Personal', text: 'Walk on five mornings', why: 'Four so far.', own: false },
        { category: 'Professional', text: 'call the auditors', why: '', own: true },
      ],
      direction: 'Keep Friday light.',
    },
  })
})

test('plan flow - goals are sorted within their category, and the new order reaches the plan', () => {
  let state = withProposal(emptyFlow(), PROPOSAL, false)
  state = addGoal(state, 'Professional', 'call the auditors')
  state = addGoal(state, 'Personal', 'stretch before bed')
  const beforeKey = choicesKey(state)
  const auditors = state.goals.find((g) => g.text === 'call the auditors')!
  const stretch = state.goals.find((g) => g.text === 'stretch before bed')!

  const sameOutLow = moveGoal(state, auditors.id, -1)
  const sameOutHigh = moveGoal(state, auditors.id, 9)
  const samePlace = moveGoal(state, auditors.id, 2)
  const sameMissing = moveGoal(state, 'missing', 0)

  state = moveGoal(state, auditors.id, 0)
  const afterProfMove = state.goals.filter((g) => g.category === 'Personal').map((g) => g.text)
  state = moveGoal(state, stretch.id, 0)

  assert({
    given: 'a typed professional goal and a typed personal goal each moved to the top of their category',
    should: 'reorder each category independently, ignore invalid moves, and pass the new order into composeInput',
    actual: {
      noops: [sameOutLow === state, sameOutHigh === state, samePlace === state, sameMissing === state],
      sameIdentity: [sameOutLow === sameOutHigh, sameOutHigh === samePlace, samePlace === sameMissing],
      personalAfterProfMove: afterProfMove,
      professional: state.goals.filter((g) => g.category === 'Professional').map((g) => g.text),
      personal: state.goals.filter((g) => g.category === 'Personal').map((g) => g.text),
      composed: composeInput(state).goals.map((g) => `${g.category}: ${g.text}${g.own ? ' (own)' : ''}`),
      keyChanged: choicesKey(state) !== beforeKey,
    },
    expected: {
      noops: [false, false, false, false],
      sameIdentity: [true, true, true],
      personalAfterProfMove: ['Walk on five mornings', 'stretch before bed'],
      professional: ['call the auditors', 'Sign off the Atlas checklist', 'Decide whether to renew the lease'],
      personal: ['stretch before bed', 'Walk on five mornings'],
      composed: [
        'Professional: call the auditors (own)',
        'Professional: Sign off the Atlas checklist',
        'Personal: stretch before bed (own)',
        'Personal: Walk on five mornings',
      ],
      keyChanged: true,
    },
  })
})

test('plan flow - any goal can be edited in place, and editing an unpicked goal picks it', () => {
  let state = withProposal(emptyFlow(), PROPOSAL, false)
  state = addGoal(state, 'Professional', 'call the auditors')
  const [checklist, lease, , auditors] = state.goals
  const beforeKey = choicesKey(state)

  // Blank, unchanged, or unknown edits leave the state and picked flag untouched.
  const noops = [
    renameGoal(state, lease.id, '   '),
    renameGoal(state, lease.id, '  Decide whether   to renew the lease '),
    renameGoal(state, 'missing', 'Something else'),
  ]

  state = renameGoal(state, checklist.id, 'Sign off the Atlas\nlaunch checklist ')
  state = renameGoal(state, lease.id, 'Decide whether to renew the office lease')
  state = renameGoal(state, auditors.id, 'call the Q1 auditors')

  assert({
    given: 'a picked proposed goal, an unpicked proposed goal, and a typed goal each renamed',
    should: 'collapse whitespace, tick the edited unpicked goal, keep own/why metadata, and update composeInput',
    actual: {
      noopsSame: noops.every((next) => next === state) === false && noops[0] === noops[1] && noops[1] === noops[2],
      unpickedUnchanged: noops[0].goals.find((g) => g.id === lease.id)?.picked,
      goals: state.goals.map((g) => ({ text: g.text, picked: g.picked, own: g.own, why: g.why })),
      keyChanged: choicesKey(state) !== beforeKey,
      composed: composeInput(state).goals.map((g) => `${g.text} (own=${g.own})`),
    },
    expected: {
      noopsSame: true,
      unpickedUnchanged: false,
      goals: [
        {
          text: 'Sign off the Atlas launch checklist',
          picked: true,
          own: false,
          why: 'The launch depends on it.',
        },
        {
          text: 'Decide whether to renew the office lease',
          picked: true,
          own: false,
          why: '',
        },
        {
          text: 'Walk on five mornings',
          picked: true,
          own: false,
          why: 'Four so far.',
        },
        {
          text: 'call the Q1 auditors',
          picked: true,
          own: true,
          why: '',
        },
      ],
      keyChanged: true,
      composed: [
        'Sign off the Atlas launch checklist (own=false)',
        'Decide whether to renew the office lease (own=false)',
        'Walk on five mornings (own=false)',
        'call the Q1 auditors (own=true)',
      ],
    },
  })
})

test('plan flow - a rethink replaces Sky’s goals and keeps everything the person did', () => {
  let state = withProposal(emptyFlow(), PROPOSAL, false)
  state = addPriority(state, 'Rest on Sunday')
  state = addGoal(state, 'Personal', 'dentist')
  state = {
    ...state,
    step: 'goals',
    direction: 'Travel Thursday.',
    plan: { summaryLine: 'x', body: 'y' },
    planFor: 'k',
  }
  const before = choicesKey(state)
  const next = withProposal(
    state,
    {
      proposal: {
        priorities: [{ text: 'Something else entirely', why: '', origin: 'new' }],
        dropped: [{ text: 'Atlas launch readiness', why: 'ignored on a rethink' }],
        goals: [{ category: 'Professional', text: 'Pack for Thursday', stamp: 'Your direction', why: '', pick: true }],
      },
      read: ['Last week’s summary', 'Your 2 goals'],
      stackFrom: null,
    },
    true,
  )
  assert({
    given: 'a rethink with a direction, after a priority and a goal were typed and a plan was written',
    should: 'keep the order, the typed goal, the step and the stack’s week; swap Sky’s goals; and drop the stale plan',
    actual: {
      priorities: next.priorities.map((p) => p.text),
      leftOut: next.leftOut.map((p) => p.text),
      goals: next.goals.map((g) => `${g.text}${g.own ? ' (typed)' : ''}`),
      step: next.step,
      stackFrom: next.stackFrom,
      rethought: next.rethought,
      plan: next.plan,
      changed: choicesKey(next) !== before,
      newIds: next.goals.every((g) => g.own || !state.goals.some((old) => old.id === g.id)),
    },
    expected: {
      priorities: ['Atlas launch readiness', 'Hire the ops lead', 'Rest on Sunday'],
      leftOut: ['Close the Q4 books'],
      goals: ['Pack for Thursday', 'dentist (typed)'],
      step: 'goals',
      stackFrom: '2031-W06',
      rethought: 'Travel Thursday.',
      plan: null,
      changed: true,
      newIds: true,
    },
  })
})

test('plan flow - a kept draft comes back whole, and anything else starts over', () => {
  const state = { ...withProposal(emptyFlow(), PROPOSAL, false), step: 'goals' as const }
  assert({
    given: 'a saved draft, nothing saved, text that is not a draft, and a draft from another version',
    should: 'restore the first and start the others fresh',
    actual: [
      restoreFlow(JSON.stringify(state)),
      restoreFlow(null).ready,
      restoreFlow('{"step":').ready,
      restoreFlow(JSON.stringify({ ...state, version: 0 })).ready,
    ],
    expected: [state, false, false, false],
  })
})

test('plan flow - weeks are said the way a person says them', () => {
  assert({
    given: 'week ids and none',
    should: 'drop the year and the leading zero',
    actual: [weekWords('2031-W06'), weekWords('2031-W37'), weekWords(null)],
    expected: ['week 6', 'week 37', null],
  })
})

test('plan flow - the plan body passes through the review editor unchanged', () => {
  const body = renderPlanBody({
    summary: 'Atlas ships this week.',
    priorities: [
      { text: 'Atlas launch readiness', why: 'The date is fixed.' },
      { text: 'Hire the ops lead', why: '' },
    ],
    goals: [
      { category: 'Professional', text: 'Sign off the Atlas checklist', why: 'The launch depends on it.', own: false },
      { category: 'Personal', text: 'Walk on five mornings', why: '', own: true },
    ],
  })
  assert({
    given: 'a plan with reasons under some lines, read and written back by the editor’s own parser',
    should: 'come back character for character, so the week page still reads every line',
    actual: serializeDocument(parseDocument(body)).trimEnd(),
    expected: body,
  })
})
