import { ROLES, taskProfile } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { MODEL_TASKS } from '#universal/ai/tasks.ts'
import { applyCodeEdits, tweakView } from './tweakSlide.ts'

test('slide-tweak task assignment follows reasoning role by default, honors overrides, and resets cleanly', () => {
  const baseAi = { models: { strong: '', fast: '', transcription: '' } }
  const registered = MODEL_TASKS.find((task) => task.id === 'slide-tweak')
  const defaultProfile = taskProfile('slide-tweak', baseAi)
  const roleOverride = taskProfile('slide-tweak', {
    ...baseAi,
    taskAssignments: { 'slide-tweak': { kind: 'role', value: 'fast' } },
  })
  const taskPin = taskProfile('slide-tweak', {
    ...baseAi,
    taskAssignments: { 'slide-tweak': { kind: 'preset', value: 'default-sonnet-4' } },
  })
  const afterReset = taskProfile('slide-tweak', {
    ...baseAi,
    taskAssignments: {},
  })

  assert({
    given: 'synthetic AI config with default role, changed role, pinned preset, and reset',
    should: 'resolve reasoning by default, follow role/preset overrides, and restore default on reset',
    actual: {
      found: Boolean(registered),
      defaultRole: registered?.role,
      defaultProfile,
      roleOverride,
      taskPin,
      afterReset,
    },
    expected: {
      found: true,
      defaultRole: 'reasoning',
      defaultProfile: ROLES.reasoning,
      roleOverride: ROLES.fast,
      taskPin: 'default-sonnet-4',
      afterReset: ROLES.reasoning,
    },
  })
})

test('tweakView passes slide context and available media, compiles revisions, and rejects broken TSX', async () => {
  const baseCode = `
import { Slide, SlideDeck, Text } from '@sky/view'
export default function View({ data }: { data: { subtitle: string } }) {
  return (
    <SlideDeck title="Atlas Overview">
      <Slide layout="cover" title="Atlas" subtitle={data.subtitle} />
      <Slide layout="content" title="Next Steps"><Text>Ship Q2 milestone.</Text></Slide>
    </SlideDeck>
  )
}`
  let capturedPrompt = ''
  const okRes = await tweakView(
    {
      title: 'Atlas Overview',
      kind: 'slides',
      code: baseCode,
      data: JSON.stringify({ subtitle: 'Draft subtitle' }),
      media: [{ id: 'hero', filename: 'hero.png', mime: 'image/png', alt: 'Studio banner' }],
    },
    {
      instruction: 'Use hero as cover background and tighten subtitle.',
      slideIndex: 0,
      sourceIndex: 0,
      slideTitle: 'Atlas',
    },
    async (prompt) => {
      capturedPrompt = prompt
      return JSON.stringify({
        code: baseCode.replace('layout="cover"', 'layout="cover" backgroundImageId="hero"'),
        data: JSON.stringify({ subtitle: 'Q2 Product Roadmap' }),
        summary: 'Added hero background image and tightened the cover subtitle.',
      })
    },
  )

  const badRes = await tweakView(
    { title: 'Atlas Overview', kind: 'slides', code: baseCode },
    { instruction: 'Import fs' },
    async () =>
      JSON.stringify({
        code: `import fs from 'node:fs'\nexport default function View() { return <div>{String(fs)}</div> }`,
        summary: 'Broken',
      }),
  )

  const promptObj = JSON.parse(capturedPrompt) as {
    targetSlide?: { sourceSlideNumber?: number; title?: string }
    availableMedia?: Array<{ id: string }>
  }

  assert({
    given: 'a slide tweak request with attached media and both valid and invalid model outputs',
    should: 'forward slide/media context, accept valid compiled TSX, and reject disallowed imports',
    actual: {
      ok: okRes.ok,
      hasBgProp: okRes.ok && okRes.result.code.includes('backgroundImageId="hero"'),
      updatedData: okRes.ok ? okRes.result.data : null,
      summary: okRes.ok ? okRes.result.summary : null,
      promptSlideNum: promptObj.targetSlide?.sourceSlideNumber,
      promptMediaIds: promptObj.availableMedia?.map((m) => m.id),
      badOk: badRes.ok,
      badHasError: !badRes.ok && badRes.error.includes('failed to compile'),
    },
    expected: {
      ok: true,
      hasBgProp: true,
      updatedData: JSON.stringify({ subtitle: 'Q2 Product Roadmap' }),
      summary: 'Added hero background image and tightened the cover subtitle.',
      promptSlideNum: 1,
      promptMediaIds: ['hero'],
      badOk: false,
      badHasError: true,
    },
  })
})

test('applyCodeEdits patches literal text including dollar amounts and rejects missing or ambiguous targets', () => {
  const source = `const a = "$1,250.00"\nconst b = "Hold"\nconst c = "Hold"`
  const ok = applyCodeEdits(source, [{ target: 'const a = "$1,250.00"', replacement: 'const a = "$2,500.00 & $&"' }])
  const missing = applyCodeEdits(source, [{ target: 'const missing = 1', replacement: 'const missing = 2' }])
  const ambiguous = applyCodeEdits(source, [{ target: '"Hold"', replacement: '"Expand"' }])

  assert({
    given: 'unique, missing, and ambiguous code edit targets with dollar signs in the replacement',
    should: 'replace literal strings without interpreting $ sequences and reject non-unique matches',
    actual: {
      ok: ok.ok,
      patched: ok.ok ? ok.code : '',
      missingOk: missing.ok,
      missingMsg: !missing.ok && missing.error.includes('did not match'),
      ambiguousOk: ambiguous.ok,
      ambiguousMsg: !ambiguous.ok && ambiguous.error.includes('multiple places'),
    },
    expected: {
      ok: true,
      patched: `const a = "$2,500.00 & $&"\nconst b = "Hold"\nconst c = "Hold"`,
      missingOk: false,
      missingMsg: true,
      ambiguousOk: false,
      ambiguousMsg: true,
    },
  })
})

test('tweakView applies targeted edits to a large deck without rewriting untouched slides', async () => {
  const fillerSlides = Array.from({ length: 30 }, (_, idx) => {
    const rects = Array.from(
      { length: 28 },
      (_, r) => `<rect x="${r * 40}" y="20" width="32" height="120" rx="6" fill="#4F6BED" />`,
    ).join('\n')
    return `      <Slide layout="content" title="Atlas Slide ${idx + 1}">
        <svg viewBox="0 0 1120 320" width="100%">
          ${rects}
          <text x="20" y="200">Slide ${idx + 1} figure: $1,250.00</text>
        </svg>
      </Slide>`
  }).join('\n')
  const largeDeck = `import { Slide, SlideDeck } from '@sky/view'
export default function View() {
  return (
    <SlideDeck title="Atlas Annual Review">
${fillerSlides}
    </SlideDeck>
  )
}`

  const res = await tweakView(
    { title: 'Atlas Annual Review', kind: 'slides', code: largeDeck },
    { instruction: 'Update slide 4 figure to $1,840.00', slideIndex: 3, sourceIndex: 3, slideTitle: 'Atlas Slide 4' },
    async () =>
      JSON.stringify({
        edits: [
          {
            target: '<text x="20" y="200">Slide 4 figure: $1,250.00</text>',
            replacement: '<text x="20" y="200">Slide 4 figure: $1,840.00</text>',
          },
        ],
        summary: 'Updated Slide 4 figure to $1,840.00.',
      }),
  )

  assert({
    given: 'a > 40k-char 24-slide deck tweaked via a targeted single-slide edit patch',
    should: 'compile cleanly, update only the target slide literally, and leave untouched slides identical',
    actual: {
      deckOver40k: largeDeck.length > 40_000,
      ok: res.ok,
      slide4Updated: res.ok && res.result.code.includes('Slide 4 figure: $1,840.00'),
      slide3Intact: res.ok && res.result.code.includes('Slide 3 figure: $1,250.00'),
      slide5Intact: res.ok && res.result.code.includes('Slide 5 figure: $1,250.00'),
      summary: res.ok ? res.result.summary : null,
    },
    expected: {
      deckOver40k: true,
      ok: true,
      slide4Updated: true,
      slide3Intact: true,
      slide5Intact: true,
      summary: 'Updated Slide 4 figure to $1,840.00.',
    },
  })
})
