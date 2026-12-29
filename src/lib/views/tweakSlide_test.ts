import { ROLES, taskProfile } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { MODEL_TASKS } from '#universal/ai/tasks.ts'
import { tweakView } from './tweakSlide.ts'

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
