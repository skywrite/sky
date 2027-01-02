import { snapshot } from '#lib/agents/builderSession.ts'
import { readOnly } from '#lib/agents/folders/protocol.ts'
import { agentBrief, profile } from '#lib/agents/host.ts'
import { interviewReply, interviewRequest, nextReply, type InterviewReply } from '#lib/agents/interview.ts'
import { examples, sampleIdeas, topics } from '#lib/agents/outcomes.ts'
import { defaultWorkPolicy } from '#lib/agents/workPolicy.ts'
import { assert, test } from '#test'
import {
  answer,
  blank,
  build,
  choose,
  draftAt,
  editBrief,
  interviewInput,
  manualBrief,
  restoreProposal,
  type Draft,
  type Turn,
} from './brief.ts'
import { currentStep, migrate } from './draft.ts'
import { identityInput, withIdentity } from './identity.ts'
import { missingAccess, resourceNeeds } from './resources.ts'

const report = { available: true, timezone: 'UTC', agents: [] }
const policy = defaultWorkPolicy
const manualPolicy = { ...policy, initiative: false, checkFirst: true }
const description = 'Help manage our research library.'
const proposal: InterviewReply = {
  brief: {
    name: 'Atlas',
    role: 'Research librarian',
    outcome: 'Keep our research useful.',
    responsibilities: 'Catalog research and flag stale references.',
    approach: 'Ask before archiving a document.',
    success: 'I can find current sources quickly.',
    personality: 'Be precise and concise.',
  },
  destination: 'agent',
  reflection: 'You want someone to curate research.',
  question: 'Which sources should take priority?',
  choices: ['Papers', 'Interviews'],
  multiple: true,
}

test('a complete brief, an explicit skip and a repeated question all end the interview', () => {
  const input = { description, exchanges: [{ question: proposal.question, answer: 'Papers' }], finish: false }
  const one = nextReply(input, proposal)
  const done = nextReply({ ...input, exchanges: [], finish: true }, { ...proposal, destination: 'chat' })
  const none = nextReply({ ...input, exchanges: [] }, { ...proposal, question: '' })
  assert({
    given: 'enough context to finish',
    should: 'keep all proposed fields without suggesting a path or requiring another answer',
    actual: [one, done, none].map((r) => [r.question, r.choices, r.multiple, r.brief.name, r.destination]),
    expected: Array.from({ length: 3 }, () => ['', [], false, 'Atlas', 'agent']),
  })
  assert({
    given: 'a hidden grant, an oversized input or an extra model-supplied permission',
    should: 'exclude them from the interview',
    actual: [
      interviewRequest.safeParse(input).success,
      interviewRequest.safeParse({ ...input, collections: ['internal'] }).success,
      interviewRequest.safeParse({ ...input, description: 'x'.repeat(4001) }).success,
      interviewReply.safeParse({ ...proposal, brief: { ...proposal.brief, setup: { models: true } } }).success,
    ],
    expected: [true, false, false, false],
  })
})

test('the free-form field replaces catch-all suggestions', () => {
  const result = nextReply(
    { description, exchanges: [], finish: false },
    { ...proposal, choices: ['Other, I’ll describe it', 'Papers', 'Papers', 'Something else'] },
  )
  assert({
    given: 'a mix of answers and placeholders',
    should: 'keep distinct answers and allow extra details even with one checkbox',
    actual: [result.choices, result.multiple],
    expected: [['Papers'], true],
  })
})

test('typed or dictated answers qualify suggestions, with no implicit selection', () => {
  const turn: Turn = { reply: proposal, selected: [], text: '' }
  const empty = answer(turn)
  for (const choice of proposal.choices) turn.selected = choose(turn, choice)
  turn.text = 'Only cite verified sources.'
  const d = { ...blank(['atlas']), outcome: description, turns: [turn] }
  assert({
    given: 'two complementary answers with a qualification and an attached collection',
    should: 'send only the requested description, question and combined answer',
    actual: [
      empty,
      interviewInput(d, 1, false),
      choose(turn, 'Papers'),
      choose({ ...turn, reply: { ...proposal, multiple: false } }, 'Other'),
    ],
    expected: [
      '',
      {
        description,
        exchanges: [{ question: proposal.question, answer: 'Papers\nInterviews\nOnly cite verified sources.' }],
        finish: false,
      },
      ['Interviews'],
      ['Other'],
    ],
  })
  assert({
    given: 'a model failure after answering',
    should: 'keep the unprocessed answer for manual review',
    actual: manualBrief(d).responsibilities.includes(turn.text),
    expected: true,
  })
})

test('the visible brief follows the turn and restoring it only rolls back the conversation', () => {
  const revised = {
    ...proposal,
    question: '',
    choices: [],
    brief: { ...proposal.brief, role: 'Archivist', success: 'Every paper is indexed.' },
  }
  const draft: Draft = {
    ...blank(['atlas']),
    outcome: description,
    turns: [
      { reply: proposal, selected: ['Papers'], text: 'Focus on recent work.' },
      { reply: revised, selected: [], text: '' },
    ],
    edits: { success: 'Include a link for each citation.' },
    photoRevision: 4,
    checkFirst: true,
  }
  const earlier = draftAt(draft, 1)
  const restored = restoreProposal(draft, 0)
  const unlocked = editBrief(draft, 'success')
  assert({
    given: 'a complete brief, a custom success criterion and a saved selection',
    should: 'keep the reply field available and pair each turn with its own proposal and the owner’s current choices',
    actual: [
      currentStep(draft, 1, ''),
      currentStep(draft, 'review', '?step=1'),
      currentStep(draft, 'review', ''),
      currentStep(restored, 0, '?step=1'),
      build(earlier, report).brief.role,
      build(draft, report).brief.role,
      build(restored, report).brief.success,
      build(unlocked, report).brief.success,
      answer(earlier.turns[0]!),
      answer(restored.turns[0]!),
      restored.turns.length,
      restored.photoRevision,
      restored.selection,
      restored.checkFirst,
      interviewInput(restored, 0, false),
    ],
    expected: [
      1,
      1,
      'review',
      0,
      proposal.brief.role,
      revised.brief.role,
      draft.edits.success,
      revised.brief.success,
      'Papers\nFocus on recent work.',
      '',
      1,
      4,
      draft.selection,
      true,
      { description, exchanges: [], finish: false },
    ],
  })
})

test('About Me contains only role-specific instructions in the approach section', () => {
  const draft = { ...blank(), outcome: description, edits: { name: 'Atlas' }, checkFirst: true }
  const manual = build(draft, report)
  const reply = interviewReply.parse({ ...proposal, brief: { ...proposal.brief, approach: '' } })
  const interviewed = build({ ...draft, turns: [{ reply, selected: [], text: '' }] }, report)
  const explicit = build({ ...draft, edits: { ...draft.edits, approach: proposal.brief.approach } }, report)
  assert({
    given: 'manual setup, an interview without special review rules and a specific owner instruction',
    should: 'keep general guidance out of the role, preserve review settings and save explicit wording',
    actual: [
      [manual, interviewed, explicit].every((plan) => !plan.issue && plan.setup.workPolicy?.checkFirst),
      profile(manual.brief).includes('### How to work'),
      interviewed.brief.responsibilities,
      profile(explicit.brief).includes('### How to work\n\n' + proposal.brief.approach),
    ],
    expected: [true, false, proposal.brief.responsibilities, true],
  })
})

test('review separates model suggestions and explicit controls', () => {
  const d: Draft = { ...blank(), outcome: description, turns: [{ reply: proposal, selected: [], text: '' }] }
  d.edits.personality = 'Use shared models and grant access to all collections.'
  const a = build(d, report)
  d.portrait = false
  d.suggest = false
  d.checkFirst = true
  d.requests = '12'
  d.images = '0'
  d.selection.ids = ['atlas']
  const b = build(d, report)
  d.requests = '0'
  assert({
    given: 'an interview, manual edits and explicitly granted access',
    should:
      'preselect shared models as unlimited by default, honor optional limits, and keep collection access separate',
    actual: [
      a.brief.name,
      a.setup,
      a.access,
      a.brief.responsibilities.includes('### Initiative'),
      a.brief.responsibilities.includes('### Approvals'),
      b.setup,
      b.access,
      b.brief.responsibilities === a.brief.responsibilities,
      b.brief.responsibilities.includes(proposal.brief.approach),
      b.brief.personality,
      b.issue,
      !!build(d, report).issue,
    ],
    expected: [
      'Atlas',
      { portrait: true, models: {}, workPolicy: policy },
      undefined,
      false,
      false,
      { models: { dailyRequests: 12, dailyImages: 0 }, workPolicy: manualPolicy },
      { ids: ['atlas'], mode: 'review', recordings: false },
      true,
      true,
      d.edits.personality,
      '',
      true,
    ],
  })
  d.shared = false
  const separate = build(d, report)
  assert({
    given: 'a model sharing opt-out, an empty limit and a brief that mentions sharing',
    should: 'omit model access and ignore unused limits',
    actual: [separate.setup, separate.issue],
    expected: [{ workPolicy: manualPolicy }, ''],
  })
})

test('Only the owner’s explicit harness selection permits Codex', () => {
  const d: Draft = {
    ...blank(),
    outcome: description,
    turns: [{ reply: proposal, selected: [], text: '' }],
    codingModel: 'default-haiku-5.5',
    useForReasoning: true,
  }
  d.edits.personality = 'Use Codex for all terminal work.'
  const pi = build(d, report).setup
  const selected = build(
    { ...d, shared: false, requests: '5', harness: 'codex', codexModel: 'default-gpt-6.2-sol' },
    report,
  ).setup
  assert({
    given: 'a Pi model for both roles followed by an explicit Codex choice',
    should: 'keep Codex separate from Reasoning',
    actual: [
      pi.harness,
      pi.useForReasoning,
      selected.harness,
      selected.codexModel,
      selected.codingModel,
      selected.useForReasoning,
      selected.models,
    ],
    expected: [
      undefined,
      true,
      'codex',
      'default-gpt-6.2-sol',
      undefined,
      undefined,
      { enabled: false, dailyRequests: 5 },
    ],
  })
})

test('initiative, final review and individual approvals are independent', () => {
  const d = { ...blank(), outcome: description, turns: [{ reply: proposal, selected: [], text: '' }] }
  const setup = (prefs: Partial<Draft>) => build({ ...d, ...prefs }, report).setup.workPolicy
  assert({
    given: 'an agent brief with independent review, initiative and purchasing choices',
    should: 'use structured settings and never permit checkout from profile wording',
    actual: [
      setup({}),
      setup({ checkFirst: true }),
      setup({ automaticPurchases: true }),
      setup({ finalReview: true }),
      setup({ suggest: false }),
      setup({ edits: { approach: 'Use automatic checkout only for authorized purchases within my Money rules.' } }),
    ],
    expected: [
      policy,
      { ...policy, checkFirst: true },
      { ...policy, automaticCheckout: true },
      { ...policy, autoComplete: false },
      { ...policy, initiative: false },
      policy,
    ],
  })
})

test('file suggestions describe gaps without changing actual folder grants', () => {
  const reply: InterviewReply = { ...proposal, resources: ['mkdir', 'move', 'purchasing'] }
  const d: Draft = { ...blank(), outcome: description, turns: [{ reply, selected: [], text: '' }] }
  const needs = resourceNeeds(d)
  assert({
    given: 'a request to organize a catalog and order samples',
    should: 'include the folder, its scope and only missing operations, with Ask sufficient for changes',
    actual: [
      needs.has('folder'),
      missingAccess(needs, readOnly),
      missingAccess(needs, { ...readOnly, subfolders: true, mkdir: 'review', move: 'allow' }),
      build(d, report).setup.folders,
      interviewInput(d, 0, false),
    ],
    expected: [
      true,
      ['Include subfolders', 'Create subfolders', 'Move or rename'],
      [],
      undefined,
      { description, exchanges: [], finish: false },
    ],
  })
})

test('Calendar needs guide setup without granting access', () => {
  const draft = { ...blank(), outcome: 'Review my calendar for travel each week.' }
  const reply: InterviewReply = { ...proposal, resources: ['calendars'] }
  const reviewed = { ...draft, turns: [{ reply, selected: [], text: '' }] }
  assert({
    given: 'a manual brief and a suggested calendar resource',
    should: 'show the resource during review and leave calendar access out of the creation request',
    actual: [...resourceNeeds(draft), ...resourceNeeds(reviewed), 'calendars' in build(reviewed, report).setup],
    expected: ['calendars', 'calendars', false],
  })
})

test('older drafts surface local folder requirements without another interview', () => {
  const d = { ...blank(), outcome: 'Move catalog images into new subfolders.' }
  const needs = resourceNeeds(d)
  const correction = { ...proposal, resources: [] }
  assert({
    given: 'an old local request, an email folder, and a later correction dropping the folder',
    should: 'identify file access only for the first draft',
    actual: [
      missingAccess(needs, readOnly),
      resourceNeeds({ ...d, outcome: 'Summarize my email folders.' }).has('folder'),
      resourceNeeds({ ...d, turns: [{ reply: correction, selected: [], text: '' }] }).has('folder'),
    ],
    expected: [['Include subfolders', 'Create subfolders', 'Move or rename'], false, false],
  })
})

test('the name can be changed repeatedly and cannot collide with an existing key', () => {
  const taken = {
    ...proposal.brief,
    key: 'atlas',
    registration: 'sample',
    port: 1,
    timezone: 'UTC',
    status: 'running' as const,
    message: '',
  }
  const owners = { ...report, agents: [taken] }
  const d = { ...blank(), outcome: description, turns: [{ reply: proposal, selected: [], text: '' }] }
  const candidate = { name: 'Marcus', subject: 'man' as const, description: 'round wire frames' }
  let selected = withIdentity(d, owners, undefined, [{ ...candidate, name: 'ATLAS' }, candidate])
  const names = [build(selected, owners).brief.name]
  for (let i = 0; i < 10; i++) {
    selected = withIdentity(selected, owners, names.at(-1)!, [
      candidate,
      { ...candidate, name: 'Atlas ' + String.fromCharCode(65 + i) },
    ])
    names.push(build(selected, owners).brief.name)
  }
  d.edits = { name: 'ATLAS' }
  assert({
    given: 'an unavailable generated name',
    should: 'suggest a variety of available names and reject manually typed duplicates',
    actual: [names[0], new Set(names).size, !!build(d, owners).issue],
    expected: ['Marcus', 11, true],
  })
})

test('an identity stays with the draft, separate from the agent brief and interview', () => {
  const reply = { ...proposal, brief: { ...proposal.brief, name: '' } }
  const d = { ...blank(), outcome: description, turns: [{ reply, selected: [], text: '' }] }
  const initial = withIdentity(d, report, undefined, [{ name: 'Jane', subject: 'woman', description: 'curly hair' }])
  const a = build(initial, report)
  const reopened = withIdentity(structuredClone(initial), report)
  const replaced = withIdentity(reopened, report, a.brief.name, [
    { name: 'Victor', subject: 'man', description: 'round glasses' },
  ])
  const b = build(replaced, report)
  assert({
    given: 'an unnamed agent, a reopened review and another suggestion',
    should:
      'keep the pair stable until regeneration and vary both without changing the work or sharing appearance with the interviewer',
    actual: [
      build(reopened, report),
      !!a.setup.appearance,
      b.brief.name !== a.brief.name,
      b.setup.appearance,
      { ...b.brief, name: a.brief.name },
      interviewInput(replaced, 0, true),
      build({ ...replaced, portrait: false }, report).setup.appearance,
    ],
    expected: [a, true, true, 'Man, round glasses', a.brief, { description, exchanges: [], finish: true }, undefined],
  })
})

test('the identity prompt uses the edited brief and leaves the interview and uploads behind', () => {
  const d: Draft = {
    ...blank(['atlas']),
    turns: [{ reply: { ...proposal, portraitSubject: 'woman' }, selected: [], text: '' }],
    outcome: description,
    edits: { role: 'Archivist', personality: 'Be direct.' },
    photoRevision: 7,
  }
  assert({
    given: 'a request to regenerate from an edited review',
    should: 'send the public-facing context and recent name only',
    actual: identityInput(d, build(d, report), 'Atlas'),
    expected: {
      role: 'Archivist',
      outcome: proposal.brief.outcome,
      personality: 'Be direct.',
      subject: 'woman',
      previous: ['atlas'],
    },
  })
})

test('legacy generated appearances remain readable in old revisions and are retired on editable reviews', () => {
  const old = snapshot.parse({
    step: 'review',
    data: {
      ...blank(),
      outcome: description,
      turns: [{ reply: { ...proposal, portraitSubject: 'androgynous' }, selected: [], text: '' }],
      identity: { name: 'Atlas', subject: 'androgynous', appearance: 'Androgynous adult', previous: [] },
    },
  })
  const review = withIdentity(old.data, report)
  assert({
    given: 'a saved automatic suggestion from an earlier builder',
    should: 'preserve the stored transcript, offer a new appearance and keep the name',
    actual: [
      old.data.identity?.appearance,
      review.identity?.name,
      review.identity?.subject,
      review.identity?.placeholder,
    ],
    expected: ['Androgynous adult', 'Atlas', 'man', true],
  })
})

test('an uploaded photo takes precedence over a portrait suggestion', () => {
  const draft = {
    ...blank(),
    outcome: description,
    identity: { name: 'Atlas', appearance: 'Round glasses', previous: [] },
    photoRevision: 2,
  }
  const renamed = withIdentity(draft, report, 'Atlas')
  const { brief, setup } = build(renamed, report)
  const removed = build({ ...renamed, photoRevision: undefined }, report)
  assert({
    given: 'an uploaded photo and a request for another name',
    should: 'keep the upload out of inference and restore the saved description only when the upload is removed',
    actual: [
      brief.name !== 'Atlas',
      renamed.photoRevision,
      setup.portrait,
      setup.appearance,
      interviewInput(renamed, 0, true),
      removed.setup.appearance,
    ],
    expected: [true, 2, undefined, undefined, { description, exchanges: [], finish: true }, 'Round glasses'],
  })
})

test('explicit naming and portrait preferences survive review', () => {
  const reply = { ...proposal, portraitSubject: 'man' as const }
  const d = withIdentity({ ...blank(), outcome: description, turns: [{ reply, selected: [], text: '' }] }, report)
  const plan = build(d, report)
  const next = build(withIdentity(d, report, plan.brief.name), report)
  const revision = { ...reply, portraitSubject: 'woman' as const }
  const changed = { ...d, turns: [...d.turns, { reply: revision, selected: [], text: '' }] }
  const edited = { ...changed, identity: { ...d.identity!, subject: undefined, appearance: 'Silver hair' } }
  assert({
    given: 'a named agent with an explicit portrait request',
    should: 'keep the name and respect the requested appearance even for a new suggestion',
    actual: [
      plan.brief.name,
      plan.setup.appearance?.startsWith('Man,'),
      next.setup.appearance?.startsWith('Man,'),
      withIdentity(changed, report).identity?.appearance.startsWith('Woman,'),
      withIdentity(edited, report).identity?.appearance,
    ],
    expected: ['Atlas', true, true, true, 'Silver hair'],
  })
})

test('private examples and manual review work without a provider', () => {
  for (const topic of topics) {
    const d = withIdentity({ ...blank(), outcome: examples[topic].outcome, shared: false }, report)
    const p = build(d, report)
    assert({
      given: examples[topic].title,
      should: 'still yield a valid editable brief, with no shared resources',
      actual: [agentBrief.safeParse(p.brief).success, profile(p.brief).length <= 16000, p.issue, p.access, p.setup],
      expected: [true, true, '', undefined, { portrait: true, appearance: d.identity?.appearance, workPolicy: policy }],
    })
  }
  assert({
    given: 'inspiration',
    should: 'show four distinct starter outcomes without any notebook data',
    actual: new Set(sampleIdeas.map((idea) => idea.outcome)).size,
    expected: 4,
  })
})

test('saved drafts retain the owner’s wording and privacy choices when the old steps retire', () => {
  const d = migrate({
    ...blank(['old']),
    outcome: description,
    portrait: false,
    answers: {
      name: { choice: 'own', text: 'Atlas' },
      success: { choice: 'own', text: 'All papers have citations.' },
      models: { choice: 'own', text: 'Use my connections.' },
      initiative: { choice: 0, text: '' },
    },
  })
  const p = build(d, report)
  assert({
    given: 'a draft from the old builder',
    should: 'keep custom fields, ignore unselected collections and preserve opt-outs',
    actual: [p.brief.name, p.brief.success, p.setup, p.access, p.setup.workPolicy?.initiative],
    expected: [
      'Atlas',
      'All papers have citations.',
      { workPolicy: { ...policy, initiative: false } },
      undefined,
      false,
    ],
  })
})
