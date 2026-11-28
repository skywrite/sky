import { assert, test } from '#test'
import type { ChatPlan } from '#universal/ai/chatPlan.ts'
import { preflightTaskContext, toolOutputSink, webChatPromptParts, webReading } from './createSession.ts'
import type { ToolOutputEvent } from './mod.ts'
import { samplePlan } from './planTestHelpers.ts'

const MISSION = 'google:agent'

test('preflight task context keeps pending work and bounded resource references', () => {
  const plan: ChatPlan = { ...samplePlan(), version: 1, at: 0, attention: null }
  plan.steps[1]!.items = [
    { ...plan.steps[1]!, id: 'receipt', title: 'Inspect the receipt' },
    { ...plan.steps[0]!, id: 'already-checked', title: 'Already checked' },
  ]
  plan.artifacts = Array.from({ length: 12 }, (_, index) => ({
    label: `Example ${index}`,
    location: `/mock/Atlas/document-${index}.pdf`,
    evidence: 'tool-receipt-not-needed-by-the-judge',
  }))
  const task = preflightTaskContext(plan)!
  plan.note = 'x'.repeat(5000)
  plan.steps = Array.from({ length: 20 }, (_, index) => ({
    ...plan.steps[2]!,
    id: `next-${index}`,
    title: 'x'.repeat(1000),
  }))
  const bounded = preflightTaskContext(plan)!
  assert({
    given: 'a plan with completed work, unfinished child items, and many artifacts',
    should: 'send pending actions and recent locations without tool evidence, and bound large plans',
    actual: {
      empty: preflightTaskContext(null),
      next: task.nextSteps,
      resources: task.resources.map((resource) => resource.label),
      hasEvidence: JSON.stringify(task).includes('tool-receipt'),
      bounded: [bounded.note.length <= 600, bounded.nextSteps.length, bounded.nextSteps.every((s) => s.length <= 200)],
    },
    expected: {
      empty: undefined,
      next: ['Inspect the receipt', 'Check the final set'],
      resources: Array.from({ length: 8 }, (_, index) => `Example ${index + 4}`),
      hasEvidence: false,
      bounded: [true, 8, true],
    },
  })
})

/** Let a summarizer's promise land before looking at what was reported. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function narrate(sink: ReturnType<typeof toolOutputSink>, lines: string[], status: 'success' | 'error' = 'success') {
  sink({ type: 'command-start', command: MISSION, depth: 1 })
  for (const text of lines) sink({ type: 'line', text, level: 'log', command: MISSION, depth: 1 })
  sink({ type: 'command-end', command: MISSION, depth: 1, status })
}

test({ name: 'toolOutputSink - an ended run with lines gets its one line from the summarizer' }, async () => {
  const events: ToolOutputEvent[] = []
  const asked: Array<{ tool: string; lines: string[]; status: string }> = []
  const sink = toolOutputSink(
    (event) => events.push(event),
    (tool, lines, status) => {
      asked.push({ tool, lines, status })
      return Promise.resolve('Applied three updates to the plan')
    },
  )
  narrate(sink, ['◦ Mission started', '◦ Applied 3 update(s) to "Atlas Plan"'])
  await settled()
  assert({
    given: 'a run that printed two lines and ended',
    should: 'ask once, with the lines as shown and how it ended, and report the answer after the end',
    actual: { asked, events: events.map((e) => (e.type === 'tool-summary' ? `summary: ${e.text}` : e.type)) },
    expected: {
      asked: [
        { tool: 'google_agent', lines: ['Mission started', 'Applied 3 update(s) to "Atlas Plan"'], status: 'success' },
      ],
      events: ['tool-started', 'tool-line', 'tool-line', 'tool-finished', 'summary: Applied three updates to the plan'],
    },
  })
})

test({ name: 'toolOutputSink - a one-line run is its own label and asks for nothing' }, async () => {
  const events: ToolOutputEvent[] = []
  let asked = 0
  const sink = toolOutputSink(
    (event) => events.push(event),
    () => {
      asked++
      return Promise.resolve('never')
    },
  )
  narrate(sink, ['Checked 3 conversations'])
  await settled()
  assert({
    given: 'a run that said one thing',
    should: 'report no summary and never ask',
    actual: { asked, types: events.map((e) => e.type) },
    expected: { asked: 0, types: ['tool-started', 'tool-line', 'tool-finished'] },
  })
})

test({ name: 'toolOutputSink - a summarizer with nothing to say leaves the run unlabeled' }, async () => {
  const events: ToolOutputEvent[] = []
  const sink = toolOutputSink(
    (event) => events.push(event),
    () => Promise.resolve(null),
  )
  narrate(sink, ['Mission started', 'Nothing to change'], 'error')
  await settled()
  assert({
    given: 'a summarizer that answers null',
    should: 'report the end and no summary',
    actual: events.map((e) => e.type),
    expected: ['tool-started', 'tool-line', 'tool-line', 'tool-finished'],
  })
})

test({ name: 'toolOutputSink - without a summarizer the events are the three as before' }, async () => {
  const events: ToolOutputEvent[] = []
  const sink = toolOutputSink((event) => events.push(event))
  narrate(sink, ['Mission started', 'Applied 1 update(s)'])
  await settled()
  assert({
    given: 'a sink built with no summarizer',
    should: 'report start, lines, end, nothing more',
    actual: events.map((e) => e.type),
    expected: ['tool-started', 'tool-line', 'tool-line', 'tool-finished'],
  })
})

test({ name: 'webReading - a new web thread reads with the shared defaults, lean baseline included' }, () => {
  assert({
    given: 'a model with no declared window',
    should: 'sweep seven days under the 500k budget with the lean baseline on',
    actual: webReading(undefined),
    expected: { days: 7, contextTokens: 500_000, summaryBaseline: true },
  })
})

test({ name: 'webReading - a thread reads as much as its model’s window leaves' }, () => {
  assert({
    given:
      'a model that serves 131,072 tokens a request, one that serves 1M, and one whose window is all prompt and reply',
    should: 'leave room for the prompt, the tools and the reply, and give the notebook the rest',
    actual: [131_072, 1_000_000, 32_000].map((window) => webReading(window).contextTokens),
    expected: [99_072, 968_000, 0],
  })
})

test('webChatPromptParts - what changes while a chat runs rides with the message, never in the standing instructions', () => {
  const plan = (revision: number, status: string) =>
    ({ title: 'Collect the Atlas documents', revision, status, steps: [] }) as unknown as Parameters<
      typeof webChatPromptParts
    >[0]['plan']
  const decision = {
    instructions: 'This chat is about a decision.',
    reference: 'The decision as it stands: ship Atlas.',
  }
  const states = [
    { liveChats: true, plan: null, legalReview: '', drafts: '', decision: null },
    { liveChats: true, plan: plan(1, 'working'), legalReview: '', drafts: '', decision: null },
    {
      liveChats: true,
      plan: plan(2, 'done'),
      legalReview: 'Current saved agreement review: {"revision":4}',
      drafts: '',
      decision: null,
    },
    {
      liveChats: true,
      plan: plan(2, 'done'),
      legalReview: '',
      drafts: 'Current drafts: {"drafts":[]}',
      decision: null,
    },
  ]
  const parts = states.map(webChatPromptParts)
  const withDecision = webChatPromptParts({ ...states[0], decision })
  assert({
    given: 'one chat with no plan, then a plan, its next revision with a legal review, and a drafts list',
    should: 'keep the standing instructions the same text throughout and carry each changing part as reference data',
    actual: {
      sameInstructions: new Set(parts.map((part) => part.instructions)).size,
      planInInstructions: parts.some((part) => part.instructions.includes('Collect the Atlas documents')),
      reference: parts.map((part) => [
        part.referenceData?.includes('"revision":1') ?? false,
        part.referenceData?.includes('"revision":2') ?? false,
        part.referenceData?.includes('agreement review') ?? false,
        part.referenceData?.includes('Current drafts') ?? false,
      ]),
      nothingToCarry: parts[0].referenceData,
      decision: [withDecision.instructions.endsWith(decision.instructions), withDecision.referenceData],
    },
    expected: {
      sameInstructions: 1,
      planInInstructions: false,
      reference: [
        [false, false, false, false],
        [true, false, false, false],
        [false, true, true, false],
        [false, true, false, true],
      ],
      nothingToCarry: undefined,
      decision: [true, decision.reference],
    },
  })
})
