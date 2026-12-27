import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import type { ResolvedModel } from '#shared/ai/models.ts'
import Automation from '#shared/models/Automation/mod.ts'
import { assert, test } from '#test'
import { MODEL_TASKS } from '#universal/ai/tasks.ts'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { runAutomationAiTask } from './aiTask.ts'
import { configureAutomation } from './configure.ts'
import { createAutomationDeliveryLedger } from './deliveryLedger.ts'
import type { AutomationCommand } from './setupTypes.ts'
import {
  AI_TASK_COMMAND,
  createNotebookSourceReader,
  createSampleSourceReader,
  isSourceExcluded,
  validateAiTaskArgs,
  type SampleSourceEntry,
} from './sources.ts'
import { runAutomationTrial } from './trial.ts'
import { validateAutomationCharter } from './validate.ts'

const MOCK_USAGE = {
  inputTokens: { total: 400, noCache: 400, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 120, text: 120, reasoning: 0 },
}

function mockStep(parts: unknown[], unified: 'tool-calls' | 'stop' | 'error') {
  return {
    // biome-ignore lint/suspicious/noExplicitAny: AI SDK test stream chunk shape
    stream: simulateReadableStream<any>({
      chunks: [
        { type: 'stream-start', warnings: [] },
        ...parts,
        { type: 'finish', finishReason: { unified, raw: undefined }, usage: MOCK_USAGE },
      ],
    }),
  }
}

function toolStep(toolName: string, input: Record<string, unknown>, id = 'call-1') {
  return mockStep([{ type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) }], 'tool-calls')
}

function makeResolvedModel(steps: ReturnType<typeof mockStep>[]): ResolvedModel {
  const model = new MockLanguageModelV3({ provider: 'anthropic', modelId: 'claude-sonnet-5-6', doStream: steps })
  return {
    model: model as unknown as ResolvedModel['model'],
    providerOptions: {},
  }
}

const CATALOG: AutomationCommand[] = [
  {
    name: AI_TASK_COMMAND,
    description: 'Run a bounded scheduled AI task over permitted sources to filter ideas and draft privately.',
    source: 'core',
    flags: [
      { name: 'sources', kind: 'flag', type: 'stringArray', description: 'Permitted sources' },
      { name: 'exclude', kind: 'flag', type: 'stringArray', description: 'Excluded sources', optional: true },
      { name: 'tools', kind: 'flag', type: 'stringArray', description: 'Permitted tools', optional: true },
      { name: 'destination', kind: 'flag', type: 'string', description: 'Private output directory', optional: true },
      { name: 'max-duration-sec', kind: 'flag', type: 'number', description: 'Duration limit', optional: true },
      { name: 'max-cost-usd', kind: 'flag', type: 'number', description: 'Cost limit', optional: true },
      { name: 'max-steps', kind: 'flag', type: 'number', description: 'Step limit', optional: true },
      { name: 'instructions', kind: 'flag', type: 'string', description: 'Task instructions', optional: true },
    ],
  },
  {
    name: 'recap:journal',
    description: 'Recap journal entries.',
    source: 'local',
    flags: [{ name: 'day', kind: 'arg', type: 'plainDate', description: 'Day to recap' }],
  },
]

test('automation-run is registered independently from automation-setup in Settings AI tasks', () => {
  const setupTask = MODEL_TASKS.find((task) => task.id === 'automation-setup')
  const runTask = MODEL_TASKS.find((task) => task.id === 'automation-run')
  assert({
    given: 'the shared AI task registry',
    should: 'expose independent model assignments for setup and execution',
    actual: [Boolean(setupTask), Boolean(runTask), setupTask?.id !== runTask?.id],
    expected: [true, true, true],
  })
})

test('validateAiTaskArgs and validateAutomationCharter enforce private guardrails and setup-only separation', async () => {
  const publishAttempt = validateAiTaskArgs(
    {
      sources: ['newsletters/alpha.md'],
      tools: ['read-sources', 'x:publish'],
      destination: 'https://x.com/handle',
    },
    'x-ideas',
  )
  const setupLeak = validateAiTaskArgs(
    {
      sources: ['notes/examples.md'],
      destination: 'notes/automation-drafts/x-ideas',
    },
    'x-ideas',
    { setupOnlySources: ['notes/examples.md'] },
  )
  const validCharter = configureAutomation(
    {
      name: 'x-ideas',
      commands: [
        {
          run: AI_TASK_COMMAND,
          args: {
            sources: ['newsletters/alpha.md', 'newsletters/beta.md'],
            exclude: ['journal'],
            tools: ['read-sources', 'write-private-draft'],
            destination: 'notes/automation-drafts/x-ideas',
            maxDurationSec: 90,
            maxCostUsd: 0.4,
          },
        },
      ],
      onFailure: 'stop',
      at: ['EVERY-WEEKDAY 08:00'],
      brief: 'Find one strong post idea from permitted newsletters. Leave out journal. Draft privately.',
    },
    { commands: CATALOG, existingNames: new Set(), today: new PlainDate('2025-03-15') },
  )

  const charterCheck = await validateAutomationCharter(validCharter.name, validCharter.contents, {
    commands: CATALOG,
    existingNames: new Set(),
    revising: false,
    setupOnlySources: ['notes/scratch-example.md'],
  })
  const parsed = Automation.fromMarkdown(validCharter.contents, validCharter.name)

  assert({
    given: 'external publish attempts, setup-only leaks, and a valid private AI charter',
    should: 'block disallowed tools/destinations/leaks and accept a bounded private charter with onFailure: stop',
    actual: [
      publishAttempt.ok,
      !publishAttempt.ok && publishAttempt.gaps.some((g) => g.summary.includes('x:publish')),
      !publishAttempt.ok && publishAttempt.gaps.some((g) => g.summary.includes('private')),
      setupLeak.ok,
      !setupLeak.ok && setupLeak.gaps.some((g) => g.summary.includes('Setup-only')),
      charterCheck.ok,
      parsed.onFailure,
      isSourceExcluded('time/2025/W11/03-15/journal/daily.md', ['journal']),
    ],
    expected: [false, true, true, false, true, true, 'stop', true],
  })
})

test('Phase 2 proof: X scenario trial leaves first scheduled run eligible, quiet runs stay quiet, and lost access fails cleanly without publishing', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-automations-phase2-'))
  const notebookRoot = path.join(root, 'notebook')
  const stateDir = path.join(root, 'state')
  await mkdir(path.join(notebookRoot, 'newsletters'), { recursive: true })
  await mkdir(path.join(notebookRoot, 'journal'), { recursive: true })
  await mkdir(stateDir, { recursive: true })

  // Two permitted newsletters covering the same strong story + an excluded journal with a tempting exclusive
  await writeFile(
    path.join(notebookRoot, 'newsletters/alpha.md'),
    '# Alpha Digest\nBenchmark results show local-first workflows cut latency by 60%.',
  )
  await writeFile(
    path.join(notebookRoot, 'newsletters/beta.md'),
    '# Beta Dispatch\nIndependent builders replicated the local-first latency benchmark.',
  )
  await writeFile(
    path.join(notebookRoot, 'journal/today.md'),
    '# Private Journal\nTempting personal exclusive that must never appear in any draft.',
  )

  const ledger = createAutomationDeliveryLedger(stateDir)
  const notebookReader = createNotebookSourceReader(notebookRoot)
  const now = PlainDateTime.fromString('2025-03-17 08:00')

  const charter = configureAutomation(
    {
      name: 'x-ideas',
      commands: [
        {
          run: AI_TASK_COMMAND,
          args: {
            sources: ['newsletters/alpha.md', 'newsletters/beta.md'],
            exclude: ['journal'],
            tools: ['read-sources', 'write-private-draft'],
            destination: 'notes/automation-drafts/x-ideas',
            maxDurationSec: 120,
            maxCostUsd: 0.5,
          },
        },
      ],
      at: ['EVERY-WEEKDAY 08:00'],
      brief: 'Find one strong X post idea each morning from chosen newsletters. Skip weak days. Draft privately.',
    },
    { commands: CATALOG, existingNames: new Set(), today: new PlainDate('2025-03-17') },
  )

  const makeIdeaModel = () =>
    makeResolvedModel([
      toolStep('read_permitted_source', { source: 'newsletters/alpha.md' }, 'r1'),
      toolStep('read_permitted_source', { source: 'newsletters/beta.md' }, 'r2'),
      // Even if the model tries to peek at excluded journal, the tool blocks it cleanly.
      toolStep('read_permitted_source', { source: 'journal/today.md' }, 'r3'),
      toolStep('list_previously_delivered', {}, 'r4'),
      toolStep(
        'finish_task',
        {
          decision: 'deliver',
          reason: 'Both permitted newsletters highlight a concrete local-first latency benchmark.',
          items: [
            {
              key: 'local-first-latency-benchmark',
              title: 'Why local-first apps feel instant',
              summary: 'Two newsletters verified a 60% latency drop in local-first workflows.',
              draft:
                'Local-first workflows cut interaction latency by 60% in new builder benchmarks.\n\nDraft only — review before posting.',
              sourceRefs: ['newsletters/alpha.md', 'newsletters/beta.md'],
            },
          ],
        },
        'f1',
      ),
    ])

  // 1. Run two safe trials over sample sources — neither writes to disk or mutates the delivery ledger.
  const sampleSources: SampleSourceEntry[] = [
    {
      ref: 'newsletters/alpha.md',
      content: 'Benchmark results show local-first workflows cut latency by 60%.',
    },
    {
      ref: 'newsletters/beta.md',
      content: 'Independent builders replicated the local-first latency benchmark.',
    },
    {
      ref: 'journal/today.md',
      content: 'Tempting personal exclusive that must never leak.',
    },
  ]

  const trial1 = await runAutomationTrial(
    { name: charter.name, contents: charter.contents, sampleSources },
    {
      notebookRoot,
      now,
      commands: async () => CATALOG,
      existingNames: async () => new Set(),
      sourceReader: notebookReader,
      deliveryLedger: ledger,
      model: makeIdeaModel(),
    },
  )
  const trial2 = await runAutomationTrial(
    { name: charter.name, contents: charter.contents, sampleSources },
    {
      notebookRoot,
      now,
      commands: async () => CATALOG,
      existingNames: async () => new Set(),
      sourceReader: notebookReader,
      deliveryLedger: ledger,
      model: makeIdeaModel(),
    },
  )

  const draftsDir = path.join(notebookRoot, 'notes/automation-drafts/x-ideas')
  const filesAfterTrials = await readdir(draftsDir).catch(() => [])
  const ledgerAfterTrials = await ledger.list('x-ideas')

  assert({
    given: 'running the safe trial twice with sample sources including an excluded journal',
    should: 'produce isolated drafts from permitted sources only, write nothing, and leave delivery memory untouched',
    actual: [
      trial1.outcome,
      trial2.outcome,
      trial1.samples[0]?.sources,
      trial1.samples[0]?.draft.includes('exclusive'),
      trial1.checkedSources,
      trial1.suppressedEffects.includes('delivery-ledger'),
      filesAfterTrials,
      ledgerAfterTrials.length,
    ],
    expected: [
      'acted',
      'acted',
      ['newsletters/alpha.md', 'newsletters/beta.md'],
      false,
      ['newsletters/alpha.md', 'newsletters/beta.md'],
      true,
      [],
      0,
    ],
  })

  // 2. First real scheduled run — the story is still eligible and gets drafted once privately.
  const liveRun1 = await runAutomationAiTask({
    automationName: 'x-ideas',
    brief: charter.brief,
    args: charter.commands![0]!.args,
    mode: 'live',
    notebookRoot,
    now,
    target: 'EVERY-WEEKDAY 08:00',
    sourceReader: notebookReader,
    deliveryLedger: ledger,
    model: makeIdeaModel(),
  })

  const filesAfterLive1 = await readdir(draftsDir)
  const writtenDraft = await readFile(path.join(draftsDir, filesAfterLive1[0]!), 'utf8')
  const ledgerAfterLive1 = await ledger.list('x-ideas')

  assert({
    given: 'the first live scheduled run after two trials',
    should: 'keep the story eligible, write one private unpublished draft, and record it in the delivery ledger',
    actual: [
      liveRun1.outcome,
      filesAfterLive1.length,
      writtenDraft.includes('published: false'),
      writtenDraft.includes('status: draft'),
      writtenDraft.includes('newsletters/alpha.md'),
      ledgerAfterLive1.map((item) => item.key),
    ],
    expected: ['acted', 1, true, true, true, ['local-first-latency-benchmark']],
  })

  // 3. Next morning with unchanged sources — duplicate detection converts to a quiet run (nothing).
  const liveRun2 = await runAutomationAiTask({
    automationName: 'x-ideas',
    brief: charter.brief,
    args: charter.commands![0]!.args,
    mode: 'live',
    notebookRoot,
    now: PlainDateTime.fromString('2025-03-18 08:00'),
    target: 'EVERY-WEEKDAY 08:00',
    sourceReader: notebookReader,
    deliveryLedger: ledger,
    model: makeIdeaModel(),
  })

  assert({
    given: 'a follow-up scheduled run with unchanged sources',
    should: 'yield a quiet run, confirm both permitted sources were checked, and write no duplicate draft',
    actual: [liveRun2.outcome, liveRun2.checkedSources, (await readdir(draftsDir)).length],
    expected: ['nothing', ['newsletters/alpha.md', 'newsletters/beta.md'], 1],
  })

  // 4. Weak ideas yield a quiet run without writing or publishing anything.
  const quietModel = makeResolvedModel([
    toolStep('read_permitted_source', { source: 'newsletters/alpha.md' }, 'q1'),
    toolStep('read_permitted_source', { source: 'newsletters/beta.md' }, 'q2'),
    toolStep(
      'finish_task',
      {
        decision: 'quiet',
        reason: 'Only routine link roundups today; nothing stood out enough to draft.',
        items: [],
      },
      'q3',
    ),
  ])
  const weakRun = await runAutomationAiTask({
    automationName: 'x-ideas',
    brief: charter.brief,
    args: charter.commands![0]!.args,
    mode: 'live',
    notebookRoot,
    now: PlainDateTime.fromString('2025-03-19 08:00'),
    sourceReader: notebookReader,
    deliveryLedger: ledger,
    model: quietModel,
  })

  assert({
    given: 'permitted sources with only weak ideas',
    should: 'yield a quiet outcome without writing a draft or mutating the ledger',
    actual: [weakRun.outcome, weakRun.writtenPaths, (await readdir(draftsDir)).length],
    expected: ['nothing', [], 1],
  })

  // 5. Losing access to a permitted source yields an actionable failure and writes nothing.
  const brokenSamples: SampleSourceEntry[] = [
    { ref: 'newsletters/alpha.md', content: 'Fresh signal from Alpha.' },
    { ref: 'newsletters/beta.md', content: '', accessError: 'Feed credentials expired' },
  ]
  const lostAccessTrial = await runAutomationTrial(
    { name: charter.name, contents: charter.contents, sampleSources: brokenSamples },
    {
      notebookRoot,
      now,
      commands: async () => CATALOG,
      existingNames: async () => new Set(),
      sourceReader: notebookReader,
      deliveryLedger: ledger,
      model: makeIdeaModel(),
    },
  )

  assert({
    given: 'a permitted source that has lost access',
    should: 'fail fast with an actionable source error and produce zero drafts',
    actual: [
      lostAccessTrial.outcome,
      lostAccessTrial.failedSources[0]?.source,
      lostAccessTrial.failedSources[0]?.reason.includes('Feed credentials expired'),
      lostAccessTrial.samples.length,
    ],
    expected: ['failed', 'newsletters/beta.md', true, 0],
  })

  // 6. Cost limit stops runaway spend without saving a draft.
  const overBudgetRun = await runAutomationAiTask({
    automationName: 'x-ideas-budget',
    brief: charter.brief,
    args: { ...charter.commands![0]!.args, maxCostUsd: 0.05 },
    mode: 'live',
    notebookRoot,
    now,
    sourceReader: createSampleSourceReader(sampleSources),
    deliveryLedger: ledger,
    model: makeIdeaModel(),
    estimateCostUsd: () => 0.12,
  })

  assert({
    given: 'an AI task whose spend exceeds maxCostUsd',
    should: 'abort with a failed outcome and write nothing',
    actual: [
      overBudgetRun.outcome,
      overBudgetRun.message.includes('limit'),
      overBudgetRun.writtenPaths,
      await ledger.list('x-ideas-budget'),
    ],
    expected: ['failed', true, [], []],
  })

  // 7. Non-simulatable commands are not executed during trial and are reported explicitly in untested.
  const recapCharter = configureAutomation(
    {
      name: 'morning-journal-recap',
      commands: [{ run: 'recap:journal', args: { day: 'yesterday' } }],
      at: ['EVERY-DAY 07:00'],
      brief: 'Recap yesterday’s journal.',
    },
    { commands: CATALOG, existingNames: new Set(), today: new PlainDate('2025-03-17') },
  )
  const untestedTrial = await runAutomationTrial(
    { name: recapCharter.name, contents: recapCharter.contents },
    {
      notebookRoot,
      now,
      commands: async () => CATALOG,
      existingNames: async () => new Set(),
      sourceReader: notebookReader,
      deliveryLedger: ledger,
    },
  )

  assert({
    given: 'a command without safe trial simulation',
    should: 'validate config without executing it and report exactly what remained untested',
    actual: [
      untestedTrial.outcome,
      untestedTrial.untested.map((entry) => entry.run),
      untestedTrial.untested[0]?.reason.includes('remain untested'),
    ],
    expected: ['untested', ['recap:journal'], true],
  })

  await rm(root, { recursive: true, force: true })
})
