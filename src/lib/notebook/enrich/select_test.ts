import { NoObjectGeneratedError } from 'ai'
import type { AIErrorEntry } from '#shared/ai/errorLog.ts'
import { assert, test } from '#test'
import type { PlaceJudgment, RelCandidate, SelectRequest, SelectServices } from './select.ts'
import {
  buildPlaceJudgmentsSchema,
  buildSelectInstructions,
  buildSelectPrompt,
  rankCandidates,
  selectRel,
  validatePlaceSelection,
  validateSelection,
} from './select.ts'

const CANDIDATES: RelCandidate[] = [
  { ref: 'projects/Atlas-Rollout', inText: true, inPrior: true, uses: 12 },
  { ref: 'Acme Corp', inText: true, inPrior: false, uses: 0 },
  { ref: 'Jane Doe', inText: false, inPrior: true, uses: 3 },
  { ref: 'Beacon Labs', inText: true, inPrior: false, uses: 0, score: 5 },
]

test('validateSelection keeps only verbatim candidates, deduped', () => {
  const picked = validateSelection(['projects/atlas rollout', 'Acme Corp', 'Acme Corp', 'Nonsense Inc'], CANDIDATES)
  assert({
    given: 'normalized duplicates and a non-candidate',
    should: 'keep two canonical refs',
    actual: picked,
    expected: ['projects/Atlas-Rollout', 'Acme Corp'],
  })
})

test('rankCandidates orders by evidence class then usage then score', () => {
  const ranked = rankCandidates(CANDIDATES)
  assert({
    given: 'a text+prior candidate',
    should: 'rank it first',
    actual: ranked[0],
    expected: 'projects/Atlas-Rollout',
  })
  assert({
    given: 'two text-only candidates',
    should: 'break the tie by score',
    actual: ranked[1],
    expected: 'Beacon Labs',
  })
  assert({ given: 'the cap', should: 'stop at two', actual: ranked.length, expected: 2 })
})

test('buildSelectInstructions annotates evidence and exemplars', () => {
  const text = buildSelectInstructions({
    body: 'x',
    candidates: CANDIDATES,
    exemplars: [{ summary: 'Rollout status sync', rel: ['projects/Atlas-Rollout'] }],
  })
  assert({
    given: 'a text+prior candidate',
    should: 'show both evidence kinds',
    actual: text.includes('named in the text; prior precedent, 12 prior uses'),
    expected: true,
  })
  assert({
    given: 'an exemplar',
    should: 'render the summary → rel pair',
    actual: text.includes('"Rollout status sync" → projects/Atlas-Rollout'),
    expected: true,
  })
})

test('place selection requires a unique subject judgment grounded in the named place and visible source', () => {
  const quote = 'France faces a housing shortage.'
  const place: RelCandidate = {
    ref: 'places/FR',
    inText: true,
    inPrior: false,
    uses: 0,
    placeEvidence: [{ name: 'France', quote }],
  }
  const req: SelectRequest = { body: quote, candidates: [place, CANDIDATES[1]!], exemplars: [] }
  const subject: PlaceJudgment = {
    ref: place.ref,
    role: 'subject',
    reason: 'Local housing conditions are the topic.',
  }
  const picked = [place.ref, 'Acme Corp']
  const invalid: PlaceJudgment[][] = [
    [],
    [{ ...subject, role: 'incidental' }],
    [{ ...subject, role: 'not_a_place' }],
    [{ ...subject, reason: ' ' }],
    [subject, { ...subject, role: 'incidental' }],
    [{ ...subject, ref: 'places/CA' }],
  ]
  assert({
    given: 'a model selecting a place with missing, incidental, conflicting or ungrounded support',
    should: 'drop that place while preserving a valid ordinary entity selection',
    actual: invalid.map((judgments) => validatePlaceSelection(picked, judgments, req)),
    expected: invalid.map(() => ['Acme Corp']),
  })
  assert({
    given: 'a substantive place with an exact named excerpt, early in the text or past 8k characters',
    should: 'keep the judgment wherever the excerpt sits, and only when an extracted place name supports it',
    actual: [
      validatePlaceSelection(picked, [subject], req),
      validatePlaceSelection(picked, [subject], { ...req, placesOnly: true }),
      validatePlaceSelection([], [subject], { ...req, placesOnly: true }),
      validatePlaceSelection(picked, [subject], { ...req, body: 'x '.repeat(3500) + quote }),
      validatePlaceSelection(picked, [subject], { ...req, body: 'x '.repeat(4500) + quote }),
      validatePlaceSelection(picked, [subject], {
        ...req,
        candidates: [{ ...place, placeEvidence: [] }, CANDIDATES[1]!],
      }),
      ...['Invented claim about France.', 'housing shortage'].map((evidence) =>
        validatePlaceSelection(picked, [subject], {
          ...req,
          candidates: [{ ...place, placeEvidence: [{ name: 'France', quote: evidence }] }, CANDIDATES[1]!],
        }),
      ),
    ],
    expected: [picked, [place.ref], [place.ref], picked, picked, ['Acme Corp'], ['Acme Corp'], ['Acme Corp']],
  })
})

test('place selection reuses original multiline evidence without another model quotation', () => {
  const quote = 'France faces a housing shortage.\n\nPublic rents keep rising.'
  const candidate: RelCandidate = {
    ref: 'places/FR',
    inText: true,
    inPrior: false,
    uses: 0,
    placeEvidence: [{ name: 'France', quote }],
  }
  const req: SelectRequest = { body: quote, candidates: [candidate], exemplars: [] }
  const judgment: PlaceJudgment = {
    ref: candidate.ref,
    role: 'subject',
    reason: 'The place’s housing conditions are discussed.',
  }
  assert({
    given: 'original multiline evidence, changed wording, or noncontiguous passages',
    should: 'accept only the original grounded evidence without requiring the selector to quote it again',
    actual: [
      validatePlaceSelection([candidate.ref], [judgment], req),
      validatePlaceSelection([candidate.ref], [judgment], {
        ...req,
        candidates: [{ ...candidate, placeEvidence: [{ name: 'France', quote: 'France faces a housing crisis.' }] }],
      }),
      validatePlaceSelection([candidate.ref], [judgment], {
        ...req,
        body: quote.replace('\n\n', '\n\nAnother topic.\n\n'),
      }),
    ],
    expected: [[candidate.ref], [], []],
  })
})

test('travel destinations qualify with grounded evidence alongside place topics, with no count limit', () => {
  const body = 'France trip: met the team, then visited Canada. We discussed local housing in Spain.'
  const candidates = ['France', 'Canada', 'Spain'].map((name) => ({
    ref: `places/mock/${name}`,
    inText: true,
    inPrior: false,
    uses: 0,
    placeEvidence: [{ name, quote: body }],
  }))
  const judgments: PlaceJudgment[] = candidates.map((candidate, i) => ({
    ref: candidate.ref,
    role: i < 2 ? 'destination' : 'subject',
    reason: i < 2 ? 'The entry recounts a business trip to this destination.' : 'Local housing is discussed.',
  }))
  const req: SelectRequest = { body, candidates, exemplars: [], placesOnly: true }
  assert({
    given: 'two travel destinations and a place topic',
    should: 'accept all three',
    actual: validatePlaceSelection([], judgments, req),
    expected: candidates.map((c) => c.ref),
  })
  assert({
    given: 'a destination judgment with conflicting, missing or ungrounded support',
    should: 'enforce the same checks as for place topics',
    actual: [
      validatePlaceSelection([], [judgments[0]!, { ...judgments[0]!, role: 'incidental' }], req),
      validatePlaceSelection([], [{ ...judgments[0]!, reason: ' ' }], req),
      validatePlaceSelection([], [judgments[0]!], { ...req, body: 'Unrelated entry.' }),
      validatePlaceSelection([candidates[0]!.ref], [judgments[0]!], { ...req, placesOnly: false }),
    ],
    expected: [[], [], [], [candidates[0]!.ref]],
  })
})

test('place judgment output requires an assessment for every place candidate', () => {
  const schema = buildPlaceJudgmentsSchema([
    { ...CANDIDATES[0]!, ref: 'places/FR' },
    { ...CANDIDATES[0]!, ref: 'places/CA' },
    CANDIDATES[1]!,
  ])
  const destination = { role: 'destination', reason: 'The entry recounts a visit.' }
  const incidental = { role: 'incidental', reason: 'Only a passing reference.' }
  assert({
    given: 'complete, empty, partial and substituted candidate assessments',
    should: 'require both place judgments while ordinary entity candidates remain context',
    actual: [
      { 'places/FR': destination, 'places/CA': incidental },
      {},
      { 'places/FR': destination },
      { 'places/FR': destination, 'places/ES': incidental },
    ].map((places) => schema.safeParse({ places }).success),
    expected: [true, false, false, false],
  })
})

/** Selector services whose model gives `answers` in turn (an Error rejects) and whose log is kept. */
function scripted(answers: unknown[]) {
  const reports: AIErrorEntry[] = []
  let asked = 0
  const services: SelectServices = {
    ask: async () => {
      const answer = answers[asked++]
      if (answer instanceof Error) throw answer
      return answer
    },
    report: async (entry) => {
      reports.push(entry)
    },
  }
  return { services, reports, asked: () => asked }
}

const REQUEST: SelectRequest = {
  body: 'Acme Corp signed the Atlas rollout plan.',
  summary: 'Atlas rollout plan signed',
  kind: 'meeting',
  candidates: CANDIDATES,
  exemplars: [],
}

test('a single selection can keep a project, an organization and a grounded place together', async () => {
  const quote = 'France faces a shortage of accessible housing.'
  const project = {
    ref: 'projects/Atlas',
    purpose: 'Understand housing needs.',
    success: 'A regional plan.',
    priorLinks: 0,
  }
  const other = { ...project, ref: 'projects/Birch', purpose: 'Organize a picnic.', priorLinks: 10 }
  const req: SelectRequest = {
    body: 'Acme Corp released its survey. ' + quote,
    projects: [project, other],
    candidates: [
      CANDIDATES[1]!,
      { ref: 'places/FR', inText: true, inPrior: false, uses: 0, placeEvidence: [{ name: 'France', quote }] },
    ],
    exemplars: [],
  }
  const calls: boolean[] = []
  const result = await selectRel(req, 'balanced', {
    ask: async ({ schema, prompt }) => {
      calls.push(prompt.includes(project.purpose) && prompt.includes(other.purpose))
      return schema.parse({
        rel: ['Acme Corp', 'places/FR', other.ref],
        places: { 'places/FR': { role: 'subject', reason: 'Housing conditions are discussed.' } },
        links: [{ ref: project.ref, reason: 'Survey evidence about a regional housing need.', quote }],
      })
    },
    report: async () => {},
  })
  assert({
    given: 'one evidenced project and another returned only as an ordinary ref despite prior use',
    should: 'require independent evidence for each project and preserve the other selected subjects',
    actual: [result, calls],
    expected: [{ rel: ['Acme Corp', 'places/FR', project.ref] }, [true]],
  })
})

test('a selection naming no candidate is logged and asked once more', async () => {
  const { services, reports, asked } = scripted([{ rel: ['Acme Corp (named in the text)'] }, { rel: ['Acme Corp'] }])
  assert({
    given: 'an answer naming only a non-candidate, then a verbatim one',
    should: 'keep the second answer',
    actual: await selectRel(REQUEST, 'balanced', services),
    expected: { rel: ['Acme Corp'] },
  })
  assert({ given: 'one misfire', should: 'ask twice', actual: asked(), expected: 2 })
  assert({
    given: 'one misfire',
    should: 'log it once with what the model said',
    actual: reports.map((r) => [r.stage, r.message.includes('Named no candidate: ["Acme Corp (named in the text)"]')]),
    expected: [['rel:select', true]],
  })
})

test('a selection that fails twice is logged twice and returns its error', async () => {
  const unparsed = new NoObjectGeneratedError({
    message: 'No object generated: could not parse the response.',
    text: '{"rel": ["Acme',
    response: {} as never,
    usage: {} as never,
    finishReason: 'stop',
  })
  const { services, reports } = scripted([unparsed, new Error('Request timed out')])
  assert({
    given: 'an unparsable answer, then a timeout',
    should: 'return no refs with the last error',
    actual: await selectRel(REQUEST, 'balanced', services),
    expected: { rel: [], error: 'Request timed out' },
  })
  assert({
    given: 'an unparsable answer, then a timeout',
    should: 'log both, the first with the raw answer',
    actual: reports.map((r) => r.message.includes('Answer: {"rel": ["Acme')),
    expected: [true, false],
  })
})

test('a deliberate empty selection stands without another ask', async () => {
  const { services, reports, asked } = scripted([{ rel: [] }])
  assert({
    given: 'an empty answer',
    should: 'return no refs and no error',
    actual: await selectRel(REQUEST, 'balanced', services),
    expected: { rel: [] },
  })
  assert({
    given: 'an empty answer',
    should: 'neither ask again nor log',
    actual: [asked(), reports.length],
    expected: [1, 0],
  })
})

test('the selector considers personal contributions within a broader topic', () => {
  const chat = {
    ...REQUEST,
    kind: 'AI chat conversation',
    body: 'Jane Doe approved the Atlas rollout.',
    candidates: [{ ref: 'Jane Doe', inText: true, inPrior: false, uses: 0 }],
  }
  const rules = buildSelectInstructions(chat)
  assert({
    given: 'an ordinary chat about a project',
    should: 'include personal decisions and responsibilities while excluding passing or hypothetical mentions',
    actual: [
      rules.includes('personally decided, did, argued or are responsible for'),
      rules.includes('even when the main topic is an organization or a project'),
      rules.includes('Omit mere citations, passing mentions and suggestions for who might do future work'),
    ],
    expected: [true, true, true],
  })
  assert({
    given: 'a places-only pass and a comprehensive digest',
    should: 'retain their separate selection rules',
    actual: [{ placesOnly: true }, { comprehensive: true }].map((mode) =>
      buildSelectInstructions({ ...chat, ...mode }).includes('personally decided'),
    ),
    expected: [false, false],
  })
})

test('a selection asks for what the owner would look the entry up under, with no number', async () => {
  const bars = [REQUEST, { ...REQUEST, comprehensive: true }].map((req) => {
    const text = buildSelectInstructions(req)
    return {
      lookup: text.includes('as many as the entry is really about'),
      noLimit: text.includes('There is no count limit.'),
      number: text.includes('Choose 0-'),
      everyEntity: text.includes('Include every substantively discussed entity'),
    }
  })
  assert({
    given: 'an ordinary request and a whole-day digest',
    should: "ask for the owner's lookup without a number, and for every entity only in the digest",
    actual: bars,
    expected: [
      { lookup: true, noLimit: true, number: false, everyEntity: false },
      { lookup: false, noLimit: false, number: false, everyEntity: true },
    ],
  })
  assert({
    given: 'a text whose last line comes after 10k characters',
    should: 'show the selector all of it',
    actual: buildSelectPrompt({ ...REQUEST, body: `${'x '.repeat(5000)}Acme Corp closes.` }).includes(
      'Acme Corp closes.',
    ),
    expected: true,
  })
  const picks = ['projects/Atlas-Rollout', 'Acme Corp', 'Jane Doe', 'Beacon Labs']
  const { services } = scripted([{ rel: picks }])
  assert({
    given: 'four verbatim picks',
    should: 'keep all four',
    actual: await selectRel(REQUEST, 'balanced', services),
    expected: { rel: picks },
  })
})
