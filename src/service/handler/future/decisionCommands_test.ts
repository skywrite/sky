import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { runExecutable } from '#lib/sys/mod.ts'
import { assert, test } from '#test'

test('Future saves a decision by running decisions:create itself, with the fields the page holds', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'future-decisions-test-'))
  try {
    // Config is resolved on import, so a child process isolates the notebook.
    const result = await runExecutable(
      'bun',
      [
        '--eval',
        `
      import { mock } from 'bun:test'
      import { strict as check } from 'node:assert'
      import { mkdir, readFile, writeFile } from 'node:fs/promises'
      import * as path from 'node:path'
      import * as config from '#config'
      import dayFile from '#shared/nbfs/dayFile.ts'
      import { PlainDate } from '#universal/dates/nbdt/mod.ts'
      mock.module('open-editor', () => ({ default() {} }))
      const { createDecisionCommands } = await import('#service/handler/future/decisionCommands.ts')
      const today = PlainDate.today()
      const made = today.addDays(-3)
      // A lone dash is how a day file writes an empty list.
      for (const day of [today, made]) {
        const file = path.join(config.DIR_TIME, dayFile(day))
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, '---\\nstarted: 08:00\\ntz: UTC\\n---\\n\\n# ' + day.ymd + '\\n\\n## Personal Complete\\n-\\n')
      }
      // No service stands behind this notebook, so the tag and rel lookups are left out.
      const commands = createDecisionCommands(config, {}, { enrich: false })
      const fields = { context: 'Two Friday releases needed weekend fixes.', desiredOutcomes: 'No weekend fixes.', rel: [], category: 'Personal' }

      const kept = await commands.create({ ...fields, title: 'No releases on Fridays', decision: 'None, until the rota is staffed.', inForce: true, when: made.ymd })
      const content = await readFile(kept.file, 'utf8')
      check.ok(kept.file.includes(path.join('decisions', String(made.year), 'in-force')), kept.file)
      check.ok(content.includes('\\ninForce: true\\n'), content)
      check.ok(content.includes('\\ncreated: ' + made.ymd + '\\n'), content)
      const logged = await readFile(path.join(config.DIR_TIME, dayFile(made)), 'utf8')
      check.ok(logged.includes('decisions/' + kept.name + ' -> Decided'), logged)

      const open = await commands.create({ ...fields, title: 'Whether to add a second on-call', inForce: false, target: today.addDays(10).ymd })
      check.ok(open.file.includes(path.join('decisions', String(today.year), 'pending')), open.file)
      check.ok((await readFile(open.file, 'utf8')).includes('target: ' + today.addDays(10).ymd), 'target')

      const { default: CommandContext } = await import('#commands/lib/core/CommandContext.ts')
      const { default: CommandService } = await import('#commands/lib/core/CommandService.ts')
      const tasks = new CommandService(CommandContext.server(config, {}))
      const pending = await tasks.run('decisions:list', {})
      const decided = await tasks.run('decisions:list', { decided: true })
      check.deepEqual(pending.data.decisions.map(d => d.name), [open.name])
      check.deepEqual(decided.data.decisions.map(d => [d.name, d.status]), [[kept.name, 'in-force']])

      await check.rejects(commands.create({ ...fields, title: 'A rule with nothing decided', inForce: true }), /only be in force once it is made/)
    `,
      ],
      { env: { SKY_DIR: path.join(temp, 'notebook'), SKY_DATA_DIR: path.join(temp, 'user-data') } },
    )
    assert({
      given:
        'a decision made three days ago and still in force, an open one with a decide-by day, and one the command refuses',
      should:
        'file the first under in-force on the day it was made with its day line, the second as pending with its day, and pass on the refusal in the command’s words',
      actual: result.success || result.stderr,
      expected: true,
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('Future adds a look-back as a to-do of the decision’s own category, near or far', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'future-decisions-test-'))
  try {
    // Config is resolved on import, so a child process isolates the notebook.
    const result = await runExecutable(
      'bun',
      [
        '--eval',
        `
      import { strict as check } from 'node:assert'
      import { readFile } from 'node:fs/promises'
      import * as path from 'node:path'
      import * as config from '#config'
      import dayFile from '#shared/nbfs/dayFile.ts'
      import { PlainDate } from '#universal/dates/nbdt/mod.ts'
      const { createDecisionCommands } = await import('#service/handler/future/decisionCommands.ts')
      const commands = createDecisionCommands(config, {}, { enrich: false })
      const ask = (title) => 'Look back on “' + title + '”: did it go the way you expected?'
      const far = PlainDate.today().addDays(60).ymd
      const soon = PlainDate.today().addDays(3)

      await commands.addItem({ task: ask('Ship the Atlas beta'), when: far, category: 'Professional' })
      await commands.addItem({ task: ask('Run a 5k'), when: far, category: 'Personal' })
      const work = await readFile(config.FILE_SCHEDULE_PROFESSIONAL, 'utf8')
      const home = await readFile(config.FILE_SCHEDULE_PERSONAL, 'utf8')
      // The line ends at the task: a to-do needs no note saying which list it returns to.
      check.ok(work.includes('## ' + far + '\\n- ' + ask('Ship the Atlas beta') + '\\n'), work)
      check.ok(home.includes('## ' + far + '\\n- ' + ask('Run a 5k') + '\\n'), home)
      check.ok(!work.includes('Run a 5k') && !home.includes('Atlas'), work + home)

      await commands.addItem({ task: ask('Move the launch'), when: soon.ymd, category: 'Professional' })
      await commands.addItem({ task: ask('Hire a coach'), when: soon.ymd, category: 'Personal' })
      const day = await readFile(path.join(config.DIR_TIME, dayFile(soon)), 'utf8')
      check.ok(day.includes('## Professional Todos\\n- ' + ask('Move the launch') + '\\n'), day)
      check.ok(day.includes('## Personal Todos\\n- ' + ask('Hire a coach') + '\\n'), day)
    `,
      ],
      { env: { SKY_DIR: path.join(temp, 'notebook'), SKY_DATA_DIR: path.join(temp, 'user-data') } },
    )
    assert({
      given: 'look-backs for a work decision and a personal one, two months out and three days out',
      should:
        'add each as a to-do of its own category: in that category’s schedule when far off, with nothing after the task, and on the day itself when near',
      actual: result.success || result.stderr,
      expected: true,
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
