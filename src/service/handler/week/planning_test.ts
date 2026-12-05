import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { ComposeInput, ProposeInput, ReviseInput, WeekPlanning } from '#lib/weekPlan/types.ts'
import { WeekPlanError } from '#lib/weekPlan/types.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import { weekDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createWeekRoutes, type WeekView } from './mod.ts'

/** Tuesday morning of 2031-W11. */
const NOW = () => new ZonedDateTime(new PlainDateTime('08:00', '2031-03-11'), 'America/Chicago')
const WEEK_FILE = path.join(weekDir(new PlainDate('2031-03-10')), 'week.md')

const BODY = `## Summary

Atlas ships this week.

## Priorities

1. Atlas launch readiness
   - WHY: The date is fixed.

## Goals

### Professional

- Sign off the Atlas checklist
  - WHY: The launch depends on it.

### Personal

- Walk on five mornings`

const PLAN = { summaryLine: 'Atlas ships', body: BODY }

interface Calls {
  propose: Array<[string, string, ProposeInput]>
  compose: Array<[string, string, ComposeInput]>
  revise: Array<[string, string, ReviseInput]>
}

function scripted(calls: Calls, fail?: Error): WeekPlanning {
  return {
    async propose(week, today, input, progress) {
      calls.propose.push([week.toString(), today.ymd, input])
      progress?.({ stage: 'context' })
      progress?.({ stage: 'thinking', documents: 12 })
      if (fail) throw fail
      return {
        proposal: {
          priorities: [{ text: 'Atlas launch readiness', why: 'The date is fixed.', origin: 'kept' }],
          dropped: [],
          goals: [
            {
              category: 'Professional',
              text: 'Sign off the Atlas checklist',
              stamp: 'Due Thursday',
              why: 'The launch depends on it.',
              pick: true,
            },
          ],
        },
        read: ['Last week’s summary'],
        stackFrom: '2031-W10',
      }
    },
    async compose(week, today, input) {
      calls.compose.push([week.toString(), today.ymd, input])
      return PLAN
    },
    async revise(week, today, input) {
      calls.revise.push([week.toString(), today.ymd, input])
      return {
        summaryLine: 'Atlas ships, lightly',
        body: input.plan.body.replace('Atlas ships this week.', 'Atlas ships.'),
      }
    },
  }
}

async function notebook(planning?: WeekPlanning) {
  const base = await makeTempDir({ prefix: 'sky-week-plan-' })
  const timeDir = path.join(base, 'time')
  const calls: Calls = { propose: [], compose: [], revise: [] }
  const app = createWeekRoutes({
    markdownBaseDir: base,
    timeDir,
    now: NOW,
    captureStateDir: path.join(base, 'state'),
    commands: { startDay: async () => {}, planning: planning ?? scripted(calls) },
  })
  const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  const write = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(timeDir, rel)), { recursive: true })
    await writeFile(path.join(timeDir, rel), text)
  }
  const read = () => readFile(path.join(timeDir, WEEK_FILE), 'utf8').catch(() => null)
  return { base, timeDir, app, calls, post, write, read }
}

test('week planning - Sky proposes for the week the page names, on the notebook’s day', async () => {
  const { post, calls } = await notebook()
  const response = await post('/2031-W11/plan/propose', { direction: 'Travel Thursday.' })
  const body = (await response.json()) as { proposal: { goals: unknown[] }; read: string[]; stackFrom: string }

  assert({
    given: 'a propose request with a direction',
    should: 'ask the planner once for that week and day, and answer with its proposal',
    actual: [response.status, calls.propose, body.proposal.goals.length, body.read, body.stackFrom],
    expected: [
      200,
      [['2031-W11', '2031-03-11', { direction: 'Travel Thursday.' }]],
      1,
      ['Last week’s summary'],
      '2031-W10',
    ],
  })
})

test('week planning - a page that asks for a stream hears each stage before the result', async () => {
  const { post } = await notebook()
  const response = await post('/2031-W11/plan/propose', {}, { Accept: 'text/event-stream' })
  const events = (await response.text())
    .split('\n')
    .filter((line) => line.startsWith('event:'))
    .map((line) => line.slice(6).trim())

  assert({
    given: 'a propose request that accepts an event stream',
    should: 'send the start, the planner’s progress, and then the result',
    actual: [response.headers.get('Content-Type')?.split(';')[0], events],
    expected: ['text/event-stream', ['started', 'progress', 'progress', 'result']],
  })
})

test('week planning - a failed proposal says which week and why', async () => {
  const calls: Calls = { propose: [], compose: [], revise: [] }
  const broken = await notebook(scripted(calls, new Error('The model is unavailable.')))
  const refused = await notebook(scripted(calls, new WeekPlanError('Sky’s rewrite lost part of the plan.')))
  const first = await broken.post('/2031-W11/plan/propose', {})
  const second = await refused.post('/2031-W11/plan/propose', {})

  assert({
    given: 'a provider failure, and a refusal the planner words itself',
    should: 'name the week for the first and pass the second through as written',
    actual: [first.status, await first.json(), second.status, await second.json()],
    expected: [
      502,
      { error: 'Sky could not propose Week 11: The model is unavailable.' },
      409,
      { error: 'Sky’s rewrite lost part of the plan.' },
    ],
  })
})

test('week planning - the writer and the reviser get exactly what the page sent', async () => {
  const { post, calls } = await notebook()
  const choices = {
    priorities: [{ text: 'Atlas launch readiness', why: 'The date is fixed.' }],
    goals: [
      { category: 'Professional', text: 'Sign off the Atlas checklist', why: 'The launch depends on it.', own: false },
      { category: 'Personal', text: 'dentist', own: true },
    ],
  }
  const composed = await post('/2031-W11/plan/compose', choices)
  const revised = await post('/2031-W11/plan/revise', { plan: PLAN, feedback: ' Shorten the summary. ' })

  assert({
    given: 'chosen lines, one typed line without a reason, and a requested change',
    should: 'fill the missing reason with nothing, trim the request, and return each plan',
    actual: [
      composed.status,
      await composed.json(),
      calls.compose[0][2].goals[1],
      revised.status,
      ((await revised.json()) as { plan: { summaryLine: string } }).plan.summaryLine,
      calls.revise[0][2].feedback,
    ],
    expected: [
      200,
      { plan: PLAN },
      { category: 'Personal', text: 'dentist', why: '', own: true },
      200,
      'Atlas ships, lightly',
      'Shorten the summary.',
    ],
  })
})

test('week planning - saving writes week.md once and shows it on the page', async () => {
  const { post, read } = await notebook()
  const first = await post('/2031-W11/plan/save', { plan: PLAN })
  const saved = await read()
  const again = await post('/2031-W11/plan/save', { plan: PLAN })
  const view = ((await first.json()) as { view: WeekView; path: string }).view

  assert({
    given: 'a reviewed plan saved, then the same save sent again',
    should: 'write the file with code-stamped dates and the week heading, and treat the repeat as the same save',
    actual: {
      status: [first.status, again.status],
      file: saved,
      unchanged: (await read()) === saved,
      plan: {
        written: view.plan?.written,
        priorities: view.plan?.priorities,
        goals: view.plan?.goals.map((g) => g.text),
      },
    },
    expected: {
      status: [200, 200],
      file: `---\ncreated: 2031-03-11\nupdated: 2031-03-11\nsummary: Atlas ships\n---\n\n# 2031-W11: Week Plan\n\n${BODY}\n`,
      unchanged: true,
      plan: {
        written: true,
        priorities: ['Atlas launch readiness'],
        goals: ['Sign off the Atlas checklist', 'Walk on five mornings'],
      },
    },
  })
})

test('week planning - a plan that is already written is never replaced', async () => {
  const { post, write, read, calls } = await notebook()
  const theirs = '# 2031-W11: Week Plan\n\n## Priorities\n\n1. Rest\n'
  await write(WEEK_FILE, theirs)
  const save = await post('/2031-W11/plan/save', { plan: PLAN })
  const propose = await post('/2031-W11/plan/propose', {})

  assert({
    given: 'a week whose plan the person already wrote',
    should: 'refuse to save over it or to plan it again, name the week, and point at the file',
    actual: [save.status, await save.json(), propose.status, calls.propose.length, await read()],
    expected: [
      409,
      { error: 'Week 11 already has a plan. Open it to change it.', path: path.join('time', WEEK_FILE) },
      409,
      0,
      theirs,
    ],
  })
})

test('week planning - quick additions leave the week plannable and stay in the plan', async () => {
  const { post, write, read, app } = await notebook()
  await write(
    WEEK_FILE,
    '---\ncreated: 2031-03-10\nupdated: 2031-03-10\n---\n\n# 2031-W11: Week Plan\n\n## Goals\n\n### To do\n\n- Call Jane Doe about the lease\n<!-- sky-week-capture:abc123 -->\n',
  )
  const before = (await (await app.request('/2031-W11')).json()) as WeekView
  const save = await post('/2031-W11/plan/save', { plan: PLAN })
  const file = (await read()) ?? ''

  assert({
    given: 'a week.md that only holds a line added from the page',
    should: 'show the plan as not yet written, then keep the line and the file’s first date when the plan is saved',
    actual: [
      before.plan?.written,
      save.status,
      file.includes('created: 2031-03-10\nupdated: 2031-03-11'),
      file.endsWith(
        '- Walk on five mornings\n\n### To do\n\n- Call Jane Doe about the lease\n<!-- sky-week-capture:abc123 -->\n',
      ),
    ],
    expected: [false, 200, true, true],
  })
})

test('week planning - requests the page could not have made are refused before any work', async () => {
  const { post, calls, read, app } = await notebook()
  const without = createWeekRoutes({ markdownBaseDir: '/nowhere', timeDir: '/nowhere/time', now: NOW })
  const answers = await Promise.all([
    post('/2031-W10/plan/propose', {}),
    post('/2031-W11/plan/propose', {}, { Origin: 'https://example.com' }),
    post('/2031-W11/plan/compose', { priorities: [], goals: [] }),
    post('/2031-W11/plan/compose', {
      priorities: [],
      goals: [{ category: 'Personal', text: 'Walk <b>daily</b>', own: true }],
    }),
    post('/2031-W11/plan/save', { plan: { summaryLine: 'x', body: '## Summary\n\n<script>1</script>' } }),
    post('/2031-W11/plan/draft', {}),
    app.request('/2031-W11/plan/propose', { method: 'POST', body: '{}' }),
    without.request('/2031-W11/plan/propose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  ])

  assert({
    given:
      'a week that is over, another site, no goals, HTML in a line and in the plan, an unknown step, no JSON, and no planner',
    should: 'answer each with its own reason and neither ask the planner nor write a file',
    actual: [
      await Promise.all(
        answers.map(async (answer) => [answer.status, ((await answer.json()) as { error: string }).error]),
      ),
      calls.propose.length + calls.compose.length,
      await read(),
    ],
    expected: [
      [
        [409, 'Week 10 is over, so it can no longer be planned.'],
        [403, 'Open Sky to plan this week.'],
        [400, 'Pick at least one goal, then try again.'],
        [400, 'Use plain text, without HTML tags or comments, in “Walk <b>daily</b>”.'],
        [400, 'Use plain text in the plan, without HTML tags or comments.'],
        [404, 'Unknown planning step.'],
        [400, 'Expected a JSON request.'],
        [501, 'Planning with Sky is not available on this service.'],
      ],
      0,
      null,
    ],
  })
})
