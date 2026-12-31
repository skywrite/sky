import { NoBrowserError } from '#lib/browser/persistentContext.ts'
import { ROLES, taskProfile } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { MODEL_TASKS } from '#universal/ai/tasks.ts'
import { createRenderViewTool } from './chatTool.ts'
import {
  clearSlideReviewCache,
  type RenderedSlideCapture,
  reviewSlideDeck,
  type SlideVisualAssessment,
} from './slideReview.ts'

const FAKE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const BASE_OPTIONS = {
  runtimeJs: '',
  runtimeCss: '',
  compiled: '',
  data: {},
  photos: {},
  prompt: 'Test blind slide reviewer prompt.',
}

test('slide-review task assignment follows reasoning role by default, honors overrides, and resets cleanly', () => {
  const baseAi = { models: { strong: '', fast: '', transcription: '' } }
  const registered = MODEL_TASKS.find((task) => task.id === 'slide-review')
  const defaultProfile = taskProfile('slide-review', baseAi)
  const roleOverride = taskProfile('slide-review', {
    ...baseAi,
    taskAssignments: { 'slide-review': { kind: 'role', value: 'balanced' } },
  })
  const taskPin = taskProfile('slide-review', {
    ...baseAi,
    taskAssignments: { 'slide-review': { kind: 'preset', value: 'default-sonnet-5.6' } },
  })
  const afterReset = taskProfile('slide-review', {
    ...baseAi,
    taskAssignments: {},
  })

  assert({
    given: 'synthetic AI config with default role, role override, preset pin, and reset',
    should: 'resolve reasoning by default with medium effort, honor overrides, and restore default on reset',
    actual: {
      found: Boolean(registered),
      defaultRole: registered?.role,
      defaultEffort: registered && 'effort' in registered ? registered.effort : null,
      prompt: registered && 'prompt' in registered ? registered.prompt : null,
      defaultProfile,
      roleOverride,
      taskPin,
      afterReset,
    },
    expected: {
      found: true,
      defaultRole: 'reasoning',
      defaultEffort: 'medium',
      prompt: 'lib/views/prompts/slide-review.prompt.md',
      defaultProfile: ROLES.reasoning,
      roleOverride: ROLES.balanced,
      taskPin: 'default-sonnet-5.6',
      afterReset: ROLES.reasoning,
    },
  })
})

test('reviewSlideDeck combines DOM checks with blind vision review and caches unchanged passing slides', async () => {
  clearSlideReviewCache()

  const progressLines: string[] = []
  let passNumber = 1
  const screenshotRequests: Array<{ pass: number; slide: number; wanted: boolean }> = []
  const visionCalls: Array<{ pass: number; slideIdx: number }> = []

  const makeSlides = (pass: number): Omit<RenderedSlideCapture, 'png'>[] =>
    pass === 1
      ? [
          { slide: 1, title: 'Atlas Cover', hash: 'hash-cover-v1', domIssues: [] },
          {
            slide: 2,
            title: 'Atlas Media',
            hash: 'hash-media-v1',
            domIssues: ['Missing image placeholder: Image "hero" not attached'],
          },
          { slide: 3, title: 'Atlas Timeline', hash: 'hash-timeline-v1', domIssues: [] },
        ]
      : [
          { slide: 1, title: 'Atlas Cover', hash: 'hash-cover-v1', domIssues: [] },
          { slide: 2, title: 'Atlas Media', hash: 'hash-media-v2', domIssues: [] },
          { slide: 3, title: 'Atlas Timeline', hash: 'hash-timeline-v2', domIssues: [] },
        ]

  const renderer = async (opts: {
    shouldScreenshot?: (slide: { slide: number; hash: string; domIssues: string[] }) => boolean
  }) => {
    const slides = makeSlides(passNumber).map((s) => {
      const wanted = opts.shouldScreenshot ? opts.shouldScreenshot(s) : true
      screenshotRequests.push({ pass: passNumber, slide: s.slide, wanted })
      return { ...s, ...(wanted && { png: new Uint8Array([s.slide, passNumber]) }) }
    })
    return { slides }
  }

  const visualModel = async (png: Uint8Array): Promise<SlideVisualAssessment> => {
    const slideIdx = png[0]!
    visionCalls.push({ pass: passNumber, slideIdx })
    if (passNumber === 1 && slideIdx === 3) {
      return {
        firstFocus: 'Two identical-width timeline bars in the center',
        takeaway: 'Both rollout paths look equally long',
        verdict: 'redesign',
        reason: 'Equal-length bars contradict the headline claiming shorter rollout.',
        change: 'Replace the equal-width bars with a comparison checklist.',
      }
    }
    return {
      firstFocus: 'Main headline and central visual',
      takeaway: 'Clear summary matching the headline',
      verdict: 'pass',
      reason: 'Readable, balanced, and visually accurate.',
      change: '',
    }
  }

  const first = await reviewSlideDeck({
    ...BASE_OPTIONS,
    cacheScope: 'atlas-rollout',
    renderer,
    visualModel,
    onProgress: (line) => progressLines.push(line),
  })

  passNumber = 2
  const second = await reviewSlideDeck({
    ...BASE_OPTIONS,
    cacheScope: 'atlas-rollout',
    renderer,
    visualModel,
    onProgress: (line) => progressLines.push(line),
  })

  assert({
    given:
      'a 3-slide deck where slide 2 has a DOM media error and slide 3 fails blind review, followed by a corrected pass',
    should: 'report only slides 2 and 3 on pass 1, skip unchanged slide 1 on pass 2, and pass cleanly after fixes',
    actual: {
      firstStatus: first.status,
      firstReviewed: first.reviewed,
      firstCached: first.cached,
      firstIssueSlides: first.issues?.map((i) => ({
        slide: i.slide,
        verdict: i.verdict,
        hasDomIssue: i.domIssues.length > 0,
      })),
      secondStatus: second.status,
      secondReviewed: second.reviewed,
      secondCached: second.cached,
      pass2VisionSlides: visionCalls.filter((c) => c.pass === 2).map((c) => c.slideIdx),
      pass2Slide1Screenshotted: screenshotRequests.find((r) => r.pass === 2 && r.slide === 1)?.wanted,
      sawAttentionProgress: progressLines.some((l) => l.includes('2 need attention (slides 2, 3)')),
      sawAllClearProgress: progressLines.some((l) => l.includes('all clear')),
    },
    expected: {
      firstStatus: 'issues',
      firstReviewed: 3,
      firstCached: 0,
      firstIssueSlides: [
        { slide: 2, verdict: 'revise', hasDomIssue: true },
        { slide: 3, verdict: 'redesign', hasDomIssue: false },
      ],
      secondStatus: 'passed',
      secondReviewed: 2,
      secondCached: 1,
      pass2VisionSlides: [2, 3],
      pass2Slide1Screenshotted: false,
      sawAttentionProgress: true,
      sawAllClearProgress: true,
    },
  })
})

test('reviewSlideDeck degrades gracefully when Chromium is absent and surfaces runtime crashes', async () => {
  clearSlideReviewCache()

  const skipped = await reviewSlideDeck({
    ...BASE_OPTIONS,
    renderer: async () => {
      throw new NoBrowserError()
    },
  })

  const crashed = await reviewSlideDeck({
    ...BASE_OPTIONS,
    renderer: async () => ({ slides: [], runtimeError: 'ReferenceError: missingMetric is not defined' }),
  })

  const unreviewedWithDom = await reviewSlideDeck({
    ...BASE_OPTIONS,
    cacheScope: 'atlas-timeout',
    renderer: async () => ({
      slides: [
        {
          slide: 1,
          title: 'Overflow Slide',
          hash: 'hash-overflow',
          domIssues: ['Slide content overflows vertically by 92px and is clipped'],
          png: FAKE_PNG,
        },
      ],
    }),
    visualModel: async () => {
      throw new Error('upstream timeout')
    },
  })

  assert({
    given: 'missing browser, React runtime crash, and vision error alongside a deterministic DOM overflow',
    should:
      'skip cleanly without throwing, surface runtime errors as redesign, and preserve DOM defects if vision fails',
    actual: {
      skippedStatus: skipped.status,
      crashedStatus: crashed.status,
      crashedVerdict: crashed.issues?.[0]?.verdict,
      crashedMentionsRefError: crashed.issues?.[0]?.reason.includes('missingMetric'),
      domSurvivesStatus: unreviewedWithDom.status,
      domSurvivesUnreviewed: unreviewedWithDom.unreviewed,
      domSurvivesIssue: unreviewedWithDom.issues?.[0]?.domIssues[0]?.includes('overflows vertically'),
    },
    expected: {
      skippedStatus: 'skipped',
      crashedStatus: 'issues',
      crashedVerdict: 'redesign',
      crashedMentionsRefError: true,
      domSurvivesStatus: 'issues',
      domSurvivesUnreviewed: 1,
      domSurvivesIssue: true,
    },
  })
})

test('render_view runs visual review only on SlideDeck views and leaves charts untouched', async () => {
  const reviewedTitles: string[] = []
  const tool = createRenderViewTool(undefined, undefined, false, undefined, undefined, async (input) => {
    reviewedTitles.push(input.title)
    return {
      status: 'issues',
      slideCount: 2,
      reviewed: 2,
      cached: 0,
      issues: [
        {
          slide: 2,
          title: 'Comparison',
          verdict: 'revise',
          domIssues: [],
          reason: 'Label overlaps bar endpoint.',
          change: 'Move label to the right of the bar.',
        },
      ],
    }
  })

  const ctx = { toolCallId: 'call-1', messages: [], context: {} }
  const chartRes = await tool.execute!(
    {
      title: 'Atlas Trend',
      code: `import { Text } from '@sky/view'\nexport default function View() { return <Text>Chart</Text> }`,
    },
    ctx,
  )
  const deckRes = await tool.execute!(
    {
      title: 'Atlas Pitch',
      code: `import { Slide, SlideDeck, Text } from '@sky/view'\nexport default function View() { return <SlideDeck title="Atlas Pitch"><Slide title="Intro"><Text>Hi</Text></Slide><Slide title="Comparison"><Text>Bars</Text></Slide></SlideDeck> }`,
    },
    ctx,
  )

  assert({
    given: 'a plain chart render_view call and a SlideDeck render_view call',
    should: 'skip visual review on non-slide views and attach visualReview findings on SlideDeck views',
    actual: {
      reviewedTitles,
      chartHasReview: 'visualReview' in chartRes && Boolean(chartRes.visualReview),
      deckReviewStatus: 'visualReview' in deckRes ? deckRes.visualReview?.status : null,
      deckIssueCount: 'visualReview' in deckRes ? deckRes.visualReview?.issues?.length : 0,
    },
    expected: {
      reviewedTitles: ['Atlas Pitch'],
      chartHasReview: false,
      deckReviewStatus: 'issues',
      deckIssueCount: 1,
    },
  })
})
