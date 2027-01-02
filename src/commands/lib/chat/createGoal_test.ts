import * as path from 'node:path'
import { asSchema } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { Hono } from 'hono'
import { TRACKING_TODAY } from '#lib/tracking/testHelpers.ts'
import { approvalCard } from '#service/handler/chat/approvalCard.ts'
import { futureFixture } from '#service/handler/future/testHelpers.ts'
import { exists } from '#shared/fs/mod.ts'
import ChatEngine from '#shared/models/Chat/ChatEngine/mod.ts'
import { dayFile, readDay } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { chatStep } from '#test/agentChatModel.ts'
import { createGoalTool, goalApprovals } from './createGoal.ts'
import { getApprovalFormatter } from './notebookTools.ts'

const call = { toolCallId: 'goal-1', messages: [], context: {} }
const input = {
  title: 'Launch Atlas',
  category: 'Professional' as const,
  due: '2030-10-01',
  why: 'Get feedback from early adopters.',
}

test('create_goal shows the proposed goal and writes it to Future only after approval', async () => {
  const f = await futureFixture({ goals: false })
  try {
    const app = new Hono().route('/future/_api', f.app)
    const created: string[] = []
    const reviewed: { card: string[]; goals: number }[] = []
    const goal = createGoalTool(
      { PORT_SERVER: 9999, DIR_GOALS: f.store.dirs.goalsDir },
      (paths) => created.push(...paths),
      async (url, init) => app.request(url, init),
    )
    const run = async (approved: boolean) => {
      const model = new MockLanguageModelV4({
        doStream: [chatStep({ name: 'create_goal', input }), chatStep('Done.')],
      })
      const engine = new ChatEngine({
        model: { model },
        approvalHandler: async (request) => {
          const card = await approvalCard(request.toolName, request.input, getApprovalFormatter(request.toolName))
          reviewed.push({ card, goals: (await f.store.report()).goals.length })
          return { approved, reason: 'Test review' }
        },
      })
      engine.appendUserMessage('Set a goal to launch Atlas.')
      await engine.runTurn({ instructions: ['Test'], tools: { create_goal: goal }, toolApproval: goalApprovals })
      return JSON.stringify(model.doStreamCalls[1].prompt)
    }
    await run(false)
    const { timeDir } = f.store.dirs
    assert({
      given: 'the first goal in an empty notebook and a declined card',
      should: 'show all fields before the write and leave no goal, file reference or day',
      actual: {
        reviewed,
        goals: (await f.store.report()).goals,
        created,
        day: await exists(path.join(timeDir, dayFile(TRACKING_TODAY))),
      },
      expected: {
        reviewed: [{ card: [input.title, '', 'Professional goal · Due 2030-10-01', '', input.why], goals: 0 }],
        goals: [],
        created: [],
        day: false,
      },
    })
    const reply = await run(true)
    const { goal: saved } = await f.store.goal('Launch-Atlas')
    const day = await readDay(TRACKING_TODAY, timeDir)
    assert({
      given: 'an approved goal before the first day has started',
      should: 'record it once in Professional Complete without starting the day',
      actual: [day.started, day.lists.find((list) => list.title === 'Professional Complete')?.items],
      expected: [undefined, ['08:15 > goals/Launch-Atlas -> Created | Launch Atlas']],
    })
    assert({
      given: 'approval of the same request',
      should: 'make the goal visible immediately, record the file and return the link to the model',
      actual: [
        reviewed.length,
        saved.status,
        saved.title,
        saved.category,
        saved.due,
        saved.bodyHtml.trim(),
        created,
        reply.includes('/future/goals/Launch-Atlas'),
      ],
      expected: [
        2,
        'active',
        input.title,
        input.category,
        input.due,
        `<p>${input.why}</p>`,
        [path.join(f.root, 'goals/active/Launch-Atlas.md')],
        true,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('create_goal validates the request and uses the name reserved by Future', async () => {
  const f = await futureFixture()
  try {
    const created: string[] = []
    const goal = createGoalTool(
      { PORT_SERVER: 9999, DIR_GOALS: f.store.dirs.goalsDir },
      (paths) => created.push(...paths),
      async (_, init) => f.app.request('/goals', init),
    )
    const schema = asSchema(goal.inputSchema)
    const valid = async (raw: unknown) => (await schema.validate!(raw)).success
    assert({
      given: 'a title alone, a blank title, an impossible date and an unknown category',
      should: 'accept only the title alone',
      actual: [
        await valid({ title: 'Read more' }),
        await valid({ title: ' ' }),
        await valid({ ...input, due: '2030-02-30' }),
        await valid({ ...input, category: 'Other' }),
      ],
      expected: [true, false, false, false],
    })
    const parsed = await schema.validate!({ title: 'Run a 5k' })
    if (!parsed.success) throw parsed.error
    const result = await goal.execute!(parsed.value, call)
    assert({
      given: 'a title already used by a reached goal, without a category or deadline',
      should: 'link the newly allocated goal and leave the reached one alone',
      actual: [result, created, (await f.store.goal('Run-a-5k')).goal.status],
      expected: [
        {
          success: true,
          name: 'Run-a-5k-2',
          title: 'Run a 5k',
          category: 'Personal',
          due: null,
          href: '/future/goals/Run-a-5k-2',
        },
        [path.join(f.root, 'goals/active/Run-a-5k-2.md')],
        'reached',
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('create_goal distinguishes a refused write from a lost response', async () => {
  let attempts = 0
  const created: string[] = []
  const goal = createGoalTool(
    { PORT_SERVER: 9999, DIR_GOALS: '/notebook/goals' },
    (paths) => created.push(...paths),
    async () => {
      if (++attempts === 1) return Response.json({ message: 'Sky is still reading your notebook.' }, { status: 503 })
      throw new Error('Connection closed')
    },
  )
  const refused = await goal.execute!(input, call)
  const lost = await goal.execute!(input, call)
  assert({
    given: 'a service refusal followed by a request whose result is unknown',
    should: 'explain both cases without retrying or recording a file',
    actual: [refused, lost, attempts, created],
    expected: [
      { success: false, error: 'Could not save “Launch Atlas”. Sky is still reading your notebook.' },
      {
        success: false,
        retryable: false,
        error: 'Could not confirm whether “Launch Atlas” was saved. Check Goals in Future before trying again.',
        href: '/future',
      },
      2,
      [],
    ],
  })
})
