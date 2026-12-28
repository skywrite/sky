import { asSchema } from 'ai'
import { assert, test } from '#test'
import { createComputerTools } from './computerTools.ts'
import type { ToolRun } from './mod.ts'
import { ChatPlanController, restorePlan } from './plan.ts'
import { samplePlan } from './planTestHelpers.ts'
import type { TaskIntent } from './taskAdmission.ts'

const call = { toolCallId: 'native-1', messages: [], context: {} }
const request = { objective: 'Which revision is open?', action: 'inspect' as const }
test('computer_task keeps control and formatting checks local to Sky', async () => {
  const plan = new ChatPlanController({ runs: () => [], at: () => 1, changed: async () => {} })
  const tools = createComputerTools(plan, async () => ({ kind: 'workflow' }), {
    host: { permissions: () => ({ inspect: true, operator: true }) },
  })
  const schema = asSchema(tools.computer_task!.inputSchema)
  const accepts = async (label: string) =>
    (await schema.validate!({ action: 'task', objective: 'Check the label', goals: [{ label }] })).success
  assert({
    given: 'computer access enabled in Chat',
    should: 'omit Unicode regexes from the tool schema and still check nested labels',
    actual: [
      /\\[pP]\{/.test(JSON.stringify(await schema.jsonSchema)),
      await accepts('Café'),
      await accepts('A\u200bB'),
    ],
    expected: [false, true, false],
  })
})

test('the native chat tool is gated and a checklist cannot grant access', async () => {
  const plan = new ChatPlanController({ runs: () => [], at: () => 1, changed: async () => {} })
  await plan.update(samplePlan())
  let selections = 0
  const shown: string[] = []
  const tools = (allow: boolean, intent: TaskIntent['kind']) =>
    createComputerTools(plan, async () => ({ kind: intent }), {
      host: {
        permissions: () => ({ inspect: allow }),
        driver: {
          select: async () => {
            selections++
            shown.push(plan.plan?.attention?.kind ?? 'none')
            return {
              selected: { app: 'TextEdit', window: 'Atlas', answer: 'Revision 7' },
              close: () => {},
              perform: async () => {
                throw new Error('no input')
              },
            }
          },
        },
      },
    })
  const invoke = async (i: TaskIntent['kind']) =>
    (await tools(true, i).computer_task!.execute!(request, call)) as { success: boolean }
  const draft = await invoke('draft')
  const run = await invoke('workflow')
  await plan.pause()
  const answer = await invoke('answer')
  assert({
    given: 'disabled, draft-only, delegated and read-only requests',
    should: 'select only for consented operations, show local attention and keep paused plans paused',
    actual: [
      Object.keys(tools(false, 'workflow')),
      draft.success,
      run.success,
      answer.success,
      selections,
      shown,
      plan.plan?.status,
    ],
    expected: [[], false, true, true, 2, ['computer', 'none'], 'paused'],
  })
})
test('stop and restart do not carry a grant or accept an acknowledgment', async () => {
  const plan = new ChatPlanController({ runs: () => [], at: () => 1, changed: async () => {} })
  await plan.update(samplePlan())
  const ready = Promise.withResolvers<void>()
  const running = plan.nativeComputer(
    (signal) =>
      new Promise<boolean>((resolve) => {
        signal.addEventListener('abort', () => resolve(true), { once: true })
        ready.resolve()
      }),
    true,
  )
  await ready.promise
  const stored = restorePlan(plan.plan)
  let rejected = false
  try {
    plan.answer(plan.plan!.attention!.id)
  } catch {
    rejected = true
  }
  await plan.pause()
  assert({
    given: 'an interrupted local choice',
    should: 'cancel the helper and require a fresh picker after recovery',
    actual: [await running, rejected, stored?.status, stored?.attention, plan.plan?.status],
    expected: [true, true, 'paused', null, 'paused'],
  })
})
test('the plan cites only checked files and actual draft destinations', () => {
  const runs: ToolRun[] = ['computer_task', 'prepare_export_reply', 'computer_task'].map((tool, index) => ({
    tool,
    callId: 'test-' + index,
    status: 'success',
    started: 0,
    at: 1,
    lines: [],
    output: {
      success: true,
      outcome: index === 2 ? 'partial' : 'completed',
      report: '/tmp/made-up.pdf',
      files: ['/tmp/Atlas.pdf', '/tmp/other.pdf'],
      verified:
        tool === 'computer_task'
          ? [
              {
                check: 'export',
                source: 'Atlas',
                artifact: { path: '/tmp/Atlas.pdf', digest: 'a'.repeat(64), bytes: 15, kind: 'pdf' },
              },
            ]
          : [{ check: 'draft', source: 'https://example.com/draft' }],
      url: 'https://example.com/draft',
      draftId: 'draft-1',
    },
  }))
  const plan = new ChatPlanController({ runs: () => runs, at: () => 1, changed: async () => {} })
  assert({
    given: 'a free text claim, an unrelated file and a partial operation',
    should: 'expose only verified output locations',
    actual: plan.view().evidence.map((v) => v.locations),
    expected: [['/tmp/Atlas.pdf'], ['https://example.com/draft']],
  })
})
test('a restored plan can resume at the verified PDF until the report revision changes', async () => {
  const runs: ToolRun[] = []
  const host = { runs: () => runs, at: () => 1, changed: async () => {} }
  const plan = new ChatPlanController(host)
  const snapshot = await plan.update(samplePlan())
  const file = '/tmp/Atlas.pdf'
  const receipt = (revision: string, id: string, planId = snapshot.planId): ToolRun => ({
    tool: 'computer_task',
    callId: id,
    status: 'success',
    started: 0,
    at: 1,
    lines: [],
    output: {
      success: true,
      outcome: 'completed',
      planId,
      files: [file],
      verified: [
        {
          check: 'export',
          source: 'Atlas',
          artifact: { path: file, kind: 'pdf', bytes: 1, digest: 'a'.repeat(64), document: { id: 'Atlas', revision } },
        },
      ],
    },
  })
  runs.push(receipt('7', 'first'), receipt('8', 'unrelated', crypto.randomUUID()))
  const restored = new ChatPlanController({ ...host, plan: JSON.parse(JSON.stringify(snapshot)) })
  const a = restored.verifiedOutput('computer_task', 'first')
  const b = restored.verifiedOutput('computer_task', 'unrelated')
  runs.push(receipt('8', 'correction'))
  const c = restored.verifiedOutput('computer_task', 'first')
  const d = restored.verifiedOutput('computer_task', 'correction')
  runs.push(receipt('9', 'correction'))
  const e = restored.verifiedOutput('computer_task', 'correction')
  assert({
    given: 'restart, another plan, a corrected revision and an ambiguous reference',
    should: 'resume only from a unique current receipt in this plan',
    actual: [!!a, !!b, !!c, !!d, !!e],
    expected: [true, false, false, true, false],
  })
})

test('delegated desktop work asks for attention only while choosing a window', async () => {
  const plan = new ChatPlanController({ runs: () => [], at: () => 1, changed: async () => {} })
  await plan.update(samplePlan())
  const stages: string[] = []
  const operator = createComputerTools(plan, async () => ({ kind: 'workflow' }), {
    host: {
      permissions: () => ({ inspect: true, operator: true }),
      driver: {
        select: async () => {
          throw new Error('unexpected')
        },
        open: async () => {
          stages.push(String(plan.plan?.status))
          return {
            observe: async () => ({
              token: crypto.randomUUID(),
              scope: 'a'.repeat(64),
              app: 'Catalog',
              bundle: 'example.catalog',
              window: 'Atlas',
              configuration: 'Test',
              truncated: false,
              controls: [{ ref: 1, role: 'AXStaticText', label: 'Count', value: '3', enabled: true, actions: [] }],
            }),
            prepare: async () => {
              throw new Error('read-only')
            },
            dispatch: async () => {
              throw new Error('read-only')
            },
            close: () => {},
          }
        },
      },
      planner: async () => {
        stages.push(String(plan.plan?.status))
        return { kind: 'finish', refs: [1] }
      },
    },
  })
  const result = (await operator.computer_task!.execute!(
    { objective: 'Read the catalog count.', action: 'task' },
    call,
  )) as { report: string }
  assert({
    given: 'a delegated read',
    should: 'return control to the plan during reasoning and cite only the checked value',
    actual: [stages, plan.plan?.status, result.report],
    expected: [['needs-you', 'working'], 'working', 'Catalog — Atlas. Count = 3'],
  })
})
