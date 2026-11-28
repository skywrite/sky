import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { decisionOfStep, firstStepTodo, markFirstStep } from './firstStep.ts'
import { writeDecision } from './write.ts'

test('first step: the to-do links to its decision, and checking it off marks the decision actioned until it is undone', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'decision-first-step-'))
  try {
    const dirs = { decisionsDir: path.join(root, 'decisions'), timeDir: path.join(root, 'time') }
    const day = (ymd: string) => readFile(path.join(dirs.timeDir, dayFile(new PlainDate(ymd))), 'utf8')
    const written = await writeDecision(
      {
        name: 'Ship-Widget',
        title: 'Ship Widget in the next release',
        context: 'The widget is ready.',
        desiredOutcomes: '- Ship on time',
        decision: 'Ship it in the next release.',
        firstStep: 'Tell the team [today]',
        now: new ZonedDateTime(new PlainDateTime('09:15', '2026-03-05'), 'America/Chicago'),
        category: 'Professional Complete',
      },
      dirs,
    )
    const todo = firstStepTodo('Tell the team [today]', 'Ship-Widget')
    const decided = await day('2026-03-05')
    assert({
      given: 'a made call written with a first step',
      should: 'keep the step on the decision and put it on that day’s to-dos as a link the day page can trace back',
      actual: [
        written.markdown.includes('\nfirstStep: Tell the team [today]\n'),
        todo,
        decided.split('## Professional Todos')[1]?.split('\n## ')[0]?.includes(`- ${todo}`),
        decisionOfStep(todo),
        decisionOfStep('Tell the team'),
      ],
      expected: [true, '[Tell the team (today)](/future/decisions/Ship-Widget)', true, 'Ship-Widget', null],
    })

    const now = new ZonedDateTime(new PlainDateTime('16:40', '2026-03-06'), 'America/Chicago')
    const change = (done: boolean) =>
      markFirstStep({ name: 'Ship-Widget', done, day: '2026-03-06', list: 'Professional Todos', now, ...dirs })
    const first = await change(true)
    const again = await change(true)
    const actionedFile = await readFile(written.file, 'utf8')
    const actionedDay = await day('2026-03-06')
    const undone = await change(false)
    const undoneFile = await readFile(written.file, 'utf8')
    const undoneDay = await day('2026-03-06')
    assert({
      given: 'the to-do checked off on the next day, checked again, then opened again',
      should: 'mark the decision actioned once with a line on that day, and take both back when it is undone',
      actual: [
        [first, again, undone],
        /\nactioned: 2026-03-06 16:40/.test(actionedFile),
        actionedDay.includes('- 16:40 > decisions/Ship-Widget -> Actioned | Ship Widget in the next release'),
        undoneFile.includes('actioned:'),
        undoneDay.includes('-> Actioned'),
        await markFirstStep({
          name: 'No-Such-Decision',
          done: true,
          day: '2026-03-06',
          list: 'Professional Todos',
          now,
          ...dirs,
        }),
      ],
      expected: [['actioned', 'unchanged', 'reopened'], true, true, false, false, 'missing'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
