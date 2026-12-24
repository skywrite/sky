import { assert, test } from '#test'
import { commands } from './commands.ts'
import { createDraft, nameIndex, plan, timeline, membersOf, serializeCanvas, type Card } from './draft.ts'
import { layout, sharedBranches } from './layout.ts'
import { spokenEdits, voiceIndex, VoiceCanvas } from './voice.ts'

const people: Card[] = ['Jane Doe', 'Robin Example', 'Sam Doe', 'Alex Doe', 'Alex Example'].map((name) => ({
  id: 'people/' + name + '.md',
  name,
  aliases: name === 'Robin Example' ? ['Rob'] : [],
  role: '',
}))
const index = nameIndex(people)
const start = timeline(createDraft())
const parse = (s: string) => commands(s, index).changes

test('An owner reference uses the unique linked profile in membership and connections', () => {
  const typed = nameIndex(people, [], people[0].id)
  const voice = voiceIndex(typed)
  const command = 'Add me, myself, Jane and Sam. Sam reports to me.'
  const result = plan(start, commands(command, typed).changes, typed).state.current
  const spoken = plan(start, spokenEdits('My brother Robin, Sam and myself.', voice).changes, voice).state.current
  const missing = plan(start, commands('Add myself and Sam.', index).changes, index)
  assert({
    given: 'first-person names, a spoken introduction, or a notebook without a unique match',
    should: 'use one real profile, save a real name, and leave other members in place if the owner is unknown',
    actual: [
      membersOf(result).map((p) => p.id),
      serializeCanvas(result, people).connections[0]?.from,
      [spoken.name, ...membersOf(spoken).map((p) => p.id)],
      membersOf(missing.state.current).map((p) => p.id),
      missing.warning?.includes('About Me'),
    ],
    expected: [
      [people[0].id, people[2].id],
      'Jane Doe',
      ['', people[1].id, people[2].id, people[0].id],
      [people[2].id],
      true,
    ],
  })
})

test('Speech review cannot silently shorten a roster or invent a name', async () => {
  const names = voiceIndex(index)
  const roster = (text: string) =>
    membersOf(plan(start, spokenEdits(text, names).changes, names).state.current).map((p) => p.name)
  const canvas = new VoiceCanvas(
    names,
    async () => ({
      changes: [
        { action: 'name', names: ['Sibling Circle'] },
        { action: 'add', names: ['Jane', 'Sam'] },
      ],
    }),
    () => {},
  )
  const reviewed = await canvas.finish('Create a group with Jane, Robin and Sam. Could they help out?')
  const draft = plan(start, reviewed, names).state.current
  const revise = (text: string, prior = 'Add Jane, Robin and Sam.') => {
    let latest: string[] = []
    const session = new VoiceCanvas(
      names,
      async () => ({ changes: [] }),
      (edits) => {
        latest = membersOf(plan(start, edits, names).state.current).map((p) => p.name)
      },
    )
    session.update(prior, false)
    session.update(text, false)
    return latest
  }
  assert({
    given: 'a review omission, a shortened transcript, a substitution, a removal and a fresh utterance',
    should: 'keep omitted people only in the same list and honor real revisions',
    actual: [
      draft.name,
      commands('Call it Atlas Club.', names).changes[0]?.names[0],
      membersOf(draft).map((p) => p.name),
      revise('Add Jane and Sam.'),
      revise('Add Robin and Sam.', 'Add Jane, Robyn and Sam.'),
      revise('Add Jane, Alex Doe and Sam.'),
      revise('Add Jane, Robin and Sam. Remove Robin.'),
      revise('Add Alex Doe.'),
    ],
    expected: [
      '',
      'Atlas Club',
      roster('Add Jane, Robin and Sam.'),
      roster('Add Jane, Robin and Sam.'),
      roster('Add Jane, Robin and Sam.'),
      roster('Add Jane, Alex Doe and Sam.'),
      roster('Add Jane and Sam.'),
      ['Alex Doe'],
    ],
  })
})

test('A group follows speech as words arrive, including corrections, reports and undo', () => {
  const voice = 'Let’s create the Atlas leadership team. Add Jane, Rob, and Sam.'
  const partial = plan(start, parse('Let’s create the Atlas leadership team. Add Jane, Rob, and Sa'), index, {
    partial: true,
  })
  const first = plan(start, parse(voice + ' Rob and Sam report to Jane.'), index)
  const draft = first.state.current
  assert({
    given: 'an incomplete name, an alias and explicit reporting lines',
    should: 'create one card per person and arrange peers at equal height',
    actual: [
      partial.state.current.cards.map((p) => p.name),
      draft.name,
      draft.cards.map((p) => p.name),
      draft.connections.map((c) => c.from),
      Object.values(layout(draft, false).positions).map((p) => p.y),
    ],
    expected: [
      ['Jane Doe', 'Robin Example'],
      'Atlas Leadership Team',
      ['Jane Doe', 'Robin Example', 'Sam Doe'],
      [people[0].id, people[0].id],
      [0, 158, 158],
    ],
  })
  const update = plan(first.state, parse('Actually, Sam reports to Robin. Undo that.'), index)
  const loop = plan(first.state, parse('Jane reports to Sam.'), index)
  assert({
    given: 'a correction followed by undo and a proposed loop',
    should: 'restore the original tree and refuse the loop',
    actual: [update.state.current, !!loop.issue, loop.state.current],
    expected: [draft, true, draft],
  })
})

test('Shared names require a choice, provisional people resolve within the draft, and group roles stay contextual', () => {
  const changes = parse('Add Alex, and Morgan Sample. They report to Jane.')
  const choice = plan(start, changes, index)
  const added = plan(start, changes, index, { choices: new Map([['alex', people[4].id]]) })
  const updated = plan(added.state, parse('Morgan mentors Jane. Connect Robin and Sam.'), index)
  const removed = plan(updated.state, parse('Remove Morgan.'), index)
  assert({
    given: 'a namesake and someone new',
    should: 'respect the selection and remove only connections to the departed person',
    actual: [
      choice.question?.people.length,
      added.state.current.cards.map((p) => p.name),
      updated.state.current.cards.length,
      updated.state.current.connections.map((c) => c.type),
      removed.state.current.connections.map((c) => c.type),
    ],
    expected: [
      2,
      ['Alex Example', 'Morgan Sample', 'Jane Doe'],
      5,
      ['hierarchy', 'hierarchy', 'directional', 'association'],
      ['hierarchy', 'association'],
    ],
  })
  assert({
    given: 'a free form request and a different group name',
    should: 'defer to the model and keep the original group identity',
    actual: [
      commands('I would like Sam to supervise Robin.', index).understood,
      !!plan(added.state, parse('Create another group.'), index, { fixedName: 'Atlas' }).issue,
    ],
    expected: [false, true],
  })
})

test('Repeated conversational phrases stream names even with no punctuation and an unfinished clause', () => {
  const steps = ['Team So we will have Jane', ', we’ll have Robin', ' we will have Jane, we will have']
  assert({
    given: 'streaming words before pressing Done',
    should: 'infer each name once and ignore empty phrases',
    actual: steps.map((_, i) => {
      const input = steps.slice(0, i + 1).join('')
      const parsed = commands(input, index)
      return [parsed.understood, membersOf(plan(start, parsed.changes, index).state.current).map((p) => p.name)]
    }),
    expected: [
      [true, ['Jane Doe']],
      [true, ['Jane Doe', 'Robin Example']],
      [true, ['Jane Doe', 'Robin Example']],
    ],
  })
})

test('Generic cards exist through their connections or positions, with no duplicate roster', () => {
  const parsed = commands(
    'Add a card called Product. Add a card called Design. Put Design under Product. Add a card called Research. Connect Design to Research with the label Shared tooling. Add a card called Open role.',
    index,
  )
  const draft = plan(start, parsed.changes, index).state.current
  const saved = serializeCanvas(draft, [])
  assert({
    given: 'a hierarchy, a custom label and a standalone concept',
    should: 'store only named edges and the position of the isolated card',
    actual: [parsed.understood, membersOf(draft), saved.connections, saved.positions.map((p) => p.node)],
    expected: [
      true,
      [],
      [
        { from: 'Product', to: 'Design', type: 'hierarchy' },
        { from: 'Design', to: 'Research', type: 'association', label: 'Shared tooling' },
      ],
      ['Open role'],
    ],
  })
})

test('Mentioning a profile as a connection endpoint does not grant membership', () => {
  const diagram = plan(start, parse('Add Jane. Connect Jane to Robin.'), index).state
  const joined = plan(diagram, parse('Add Robin.'), index).state
  assert({
    given: 'a linked profile and then explicit membership',
    should: 'reuse the same endpoint and count only actual members',
    actual: [
      membersOf(diagram.current).length,
      membersOf(joined.current).length,
      joined.current.cards.length,
      joined.current.connections,
    ],
    expected: [1, 2, 2, [{ from: people[0].id, to: people[1].id, type: 'association' }]],
  })
})

test('Pronouns cover a whole spoken list, and parents and reports share a visual hierarchy', () => {
  const input = 'We will have Robin, we will have Sam. They report to Jane. Jane is the parent of Product.'
  const parsed = commands(input, index)
  const draft = plan(start, parsed.changes, index).state.current
  assert({
    given: 'one list, two reports and a separate parent-child link',
    should: 'use one hierarchy style and only label the specified connection meanings',
    actual: [parsed.understood, draft.connections.map(({ from, to, type, label }) => [from, to, type, label])],
    expected: [
      true,
      [
        [people[0].id, people[1].id, 'hierarchy', 'Manages'],
        [people[0].id, people[2].id, 'hierarchy', 'Manages'],
        [people[0].id, 'node:product', 'hierarchy', undefined],
      ],
    ],
  })
})

test('A shared descendant stays below its deepest parent and can lose just one connection', () => {
  const changes = parse(
    'Add Jane, Robin, Sam and Alex Doe. Jane and Robin are the parents of Sam. Put Alex Doe under Sam and Jane.',
  )
  const { state } = plan(start, changes, index)
  const { positions } = layout(state.current, false)
  const [jane, robin, sam, alex] = people.map((p) => p.id)
  const loop = plan(state, parse('Put Robin under Alex Doe.'), index)
  const removed = plan(state, parse('Disconnect Robin from Sam.'), index).state.current
  assert({
    given: 'two parents, two generations and an attempted loop through the second parent',
    should: 'place each card once, keep all parents, refuse the loop and preserve the other links on disconnect',
    actual: [
      Object.keys(positions).length,
      positions[jane].y === positions[robin].y,
      positions[sam].y > positions[robin].y && positions[alex].y > positions[sam].y,
      state.current.connections.length,
      !!loop.issue,
      loop.state.current === state.current,
      removed.connections.map((c) => [c.from, c.to]),
    ],
    expected: [
      4,
      true,
      true,
      4,
      true,
      true,
      [
        [jane, sam],
        [sam, alex],
        [jane, alex],
      ],
    ],
  })
})

test('Plural spoken hierarchies support shared branches and individually labeled connections', () => {
  const voice = voiceIndex(index)
  const read = (s: string) => plan(start, spokenEdits(s, voice).changes, voice).state.current
  const family = read('Sam and Alex Doe are children of Jane and Robin.')
  const reports = read('Sam reports to Jane and Robin.')
  const { paths } = sharedBranches(family.connections, layout(family, true).positions)
  const routes = sharedBranches(reports.connections, layout(reports, false).positions)
  assert({
    given: 'two children of two parents, or two managers with labeled lines',
    should: 'share the unlabeled branch and keep individual labels visible on both reports',
    actual: [
      family.connections.length,
      paths.size,
      new Set([...paths.values()].map((path) => path.split(' V')[0])).size,
      reports.connections.map((c) => [c.from, c.label]),
      routes.paths.size,
      reports.connections.every(routes.separate),
    ],
    expected: [
      4,
      4,
      2,
      [
        [people[0].id, 'Manages'],
        [people[1].id, 'Manages'],
      ],
      0,
      true,
    ],
  })
})

test('Three co-leaders can share the same team and a separate connection', () => {
  const roster = 'Add Jane, Robin, Sam and Alex Doe. '
  const leads = 'Jane, Robin and Sam lead the team.'
  const state = plan(start, parse(roster + leads), index).state
  const linked = plan(state, parse('Connect Robin and Alex Doe.'), index).state.current
  const positions = layout(linked, false).positions
  const [jane, robin, sam, alex] = people.map((p) => p.id)
  assert({
    given: 'several parents already in the roster and a line between two of the same cards',
    should: 'keep all three co-leaders at the top and undo the shared instruction in one step',
    actual: [
      linked.connections.map(({ from, to, type }) => [from, to, type]),
      [jane, robin, sam].every((id) => positions[id].y === 0 && positions[alex].y > 0),
      plan(state, parse('Undo.'), index).state.current.connections,
    ],
    expected: [
      [
        [jane, alex, 'hierarchy'],
        [robin, alex, 'hierarchy'],
        [sam, alex, 'hierarchy'],
        [robin, alex, 'association'],
      ],
      true,
      [],
    ],
  })
})

test('A spoken group title stays put as the roster and hierarchy arrive', () => {
  const title = 'Let’s create the Atlas team'
  const roster = '. So we will have Jane Doe, we will have Robin Example, and we will have Sam Doe.'
  const speech = title + roster + ' Put Sam and Robin under Jane. Jane leads the team.'
  const edits = spokenEdits(speech, index)
  const result = plan(start, edits.changes, index)
  const draft = result.state.current
  assert({
    given: 'a trailing filler, a list and a reference to the whole team',
    should: 'keep the explicit title and connect the roster without creating another card or duplicate lines',
    actual: [
      parse('Create the Atlas Team group: add'),
      parse(title + ' So'),
      edits.exact,
      !!result.issue,
      draft.name,
      draft.cards.map((p) => p.name),
      draft.connections.map((c) => c.from),
    ],
    expected: [
      [{ action: 'name', names: ['Atlas Team'] }],
      [{ action: 'name', names: ['Atlas Team'] }],
      true,
      false,
      'Atlas Team',
      ['Jane Doe', 'Robin Example', 'Sam Doe'],
      [people[0].id, people[0].id],
    ],
  })
})

test('Speech previews names before they are resolved', () => {
  const edits = spokenEdits('Add Alex and Jane', index)
  const live = plan(start, edits.changes, index, { live: true })
  const final = plan(start, edits.changes, index)
  const conversational = spokenEdits('Maybe we could bring Robin Example and Jane together on this one', index)
  const preview = plan(start, conversational.changes, index, { live: true }).state.current
  assert({
    given: 'an ambiguous first name and mentions in an unrecognized sentence',
    should: 'reserve a card while listening, require a choice at the end and draw mentions without assuming membership',
    actual: [
      live.state.current.cards.map((p) => p.name),
      !!live.state.current.cards[0]?.create,
      final.question?.people.length,
      preview.cards.map((p) => p.name),
      membersOf(preview),
    ],
    expected: [['Alex', 'Jane Doe'], true, 2, ['Robin Example', 'Jane Doe'], []],
  })
})

test('The roster, an explicit name or a group decision can outweigh the directory rank', () => {
  const scores = [
    { id: people[3].id, score: 5 },
    { id: people[4].id, score: 18 },
  ]
  const names = nameIndex(people, scores)
  const add = parse('Add Alex.')
  const ranked = plan(start, add, names)
  const exact = plan(start, parse('Add Alex Doe and Jane.'), names)
  const linked = plan(exact.state, parse('Alex reports to Jane.'), names)
  const resolved = plan(start, add, names, { choices: new Map([['alex', people[3].id]]) })
  const close = plan(start, add, nameIndex(people, [scores[0], { id: people[4].id, score: 14 }]))
  assert({
    given: 'an interaction leader, an existing roster, and two closely ranked namesakes',
    should: 'use the lead as a prior, prefer specific evidence and show the highest ranked candidate first on a tie',
    actual: [
      ranked.state.current.cards[0]?.name,
      ranked.candidates.get('alex')?.length,
      linked.state.current.connections[0]?.to,
      resolved.state.current.cards[0]?.name,
      close.question?.people.map((p) => p.name),
    ],
    expected: ['Alex Example', 2, people[3].id, 'Alex Doe', ['Alex Example', 'Alex Doe']],
  })
})

test('Voice considers alternate spellings of a first name without broadening typed or full names', () => {
  const profiles = ['Cara Example', 'Kara Sample', 'Kara Jones'].map((name, i) => ({
    name,
    id: 'p' + i,
    score: i ? 4 : 40,
    role: '',
    aliases: [],
  }))
  const directory = nameIndex(profiles, profiles)
  const names = voiceIndex(directory)
  const frames: string[][] = []
  const canvas = new VoiceCanvas(
    names,
    async () => ({ changes: [] }),
    (changes) => {
      const result = plan(start, changes, names, { live: true })
      frames.push([
        result.state.current.name,
        ...result.state.current.cards.map((c) => c.name),
        ...result.candidates.keys(),
      ])
    },
  )
  canvas.update('Create a group called My Household. Add Cara.', false)
  canvas.update('Create a group called My Household. Add Kara.', false)
  canvas.update('Create a group called My Household. Add Kara Jones.', false)
  assert({
    given: 'a changed first name during checking and then an explicit full name',
    should: 'retain the spoken spelling and ranked match until given specific evidence',
    actual: [directory.get('kara')?.length, names.get('kara')?.length, frames],
    expected: [
      2,
      3,
      [
        ['My Household', 'Cara Example', 'cara'],
        ['My Household', 'Kara Jones'],
      ],
    ],
  })
})

test('Spoken introductions keep the title separate from the people in the same breath', () => {
  const names = voiceIndex(index)
  const phrases = [
    'My Household: Jane again, Robin and Sam.',
    'The name of this group is My Household. We will have Jane, Robin and Sam.',
    'This group is called My Household: Jane, Robin, and Sam.',
    'This is my household. Jane, Robin and Sam.',
    'This group’s name is My Household. Add Jane, Robin and Sam.',
    'My Household Jane, Robin and Sam.',
    'Create a group for my household. Add Jane, Robin and Sam.',
  ]
  for (const phrase of phrases) {
    const edits = spokenEdits(phrase, names)
    const draft = plan(start, edits.changes, names).state.current
    assert({
      given: phrase,
      should: 'draw the title and actual members without a model call or extra profile',
      actual: [edits.exact, draft.name, membersOf(draft).map((p) => p.id)],
      expected: [true, 'My Household', people.slice(0, 3).map((p) => p.id)],
    })
  }
})

test('Speech corrections preserve full names and protect genuine new profiles', () => {
  const names = voiceIndex(index)
  const changes = [
    { action: 'add' as const, names: ['Jane Wells'] },
    { action: 'directional' as const, names: ['Jane Wells'], target: 'Sam' },
  ]
  const unmatched = plan(start, changes, names)
  const selected = plan(start, changes, names, { choices: new Map([['jane wells', people[0].id]]) })
  const directory = voiceIndex(nameIndex([...people, { ...people[0], name: 'Jane Well', id: 'p2' }]))
  const match = (name: string, lookup = names) =>
    plan(start, [{ action: 'add', names: [name] }], lookup).state.current.cards[0]?.name
  assert({
    given: 'a conversational word, an exact surname, a typed name, and an unrecognized spoken surname',
    should: 'correct only clear speech errors locally and let a decision resolve the unfamiliar surname',
    actual: [
      match('Jane well'),
      match('Jane Well', directory),
      match('Jane Well', index),
      unmatched.candidates.get('jane wells')?.map((p) => p.id),
      unmatched.state.current.cards[0]?.create,
      selected.state.current.cards.map((p) => p.id),
      selected.state.current.connections[0]?.from,
    ],
    expected: ['Jane Doe', 'Jane Well', 'Jane Well', [people[0].id], true, [people[0].id, people[2].id], people[0].id],
  })
})

test('A speaker can finish a roster and describe a connection without stopping', () => {
  const names = voiceIndex(index)
  const introduction = 'The name of this group'
  const roster = introduction + ' is My Household. Add Jane and Robin again'
  const read = (text: string) => plan(start, spokenEdits(text, names).changes, names)
  const partial = read(roster + ', Robin reports')
  const result = read(roster + ', Robin reports to Jane.')
  const draft = result.state.current
  assert({
    given: 'an incomplete introduction, an unfinished verb, and a comma instead of a sentence break',
    should: 'avoid false titles and surnames and keep the roster when drawing the reporting line',
    actual: [
      read(introduction).state.current.name,
      membersOf(partial.state.current).map((p) => p.name),
      result.issue,
      read(roster + ': Robin reports to Jane.').state.current.connections,
      draft.name,
      membersOf(draft).map((p) => p.name),
      draft.connections,
    ],
    expected: [
      '',
      ['Jane Doe', 'Robin Example'],
      undefined,
      draft.connections,
      'My Household',
      ['Jane Doe', 'Robin Example'],
      [{ from: people[0].id, to: people[1].id, type: 'hierarchy', label: 'Manages' }],
    ],
  })
})
