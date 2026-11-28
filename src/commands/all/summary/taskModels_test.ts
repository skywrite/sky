import { spyOn } from 'bun:test'
import TranscriptSummary from '#commands/all/audio/transcript/summary.ts'
import MeetingNew from '#commands/all/meeting/new.ts'
import { CommandResult, CommandService } from '#commands/mod.ts'
import * as loader from '#shared/config/loader.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { withDayNotebook } from '../day/_testNotebook.ts'
import SummaryDay from './day.ts'
import SummaryWeek from './week.ts'

test('summary commands resolve their own task and honor a per-run model', async () => {
  // A user's command manifest can point at another checkout or a personal command.
  const commands = [SummaryDay, SummaryWeek, MeetingNew, TranscriptSummary]
  const lookup = spyOn(CommandService.prototype, 'get').mockImplementation(async (name) => {
    const command = commands.find((candidate) => candidate.description.name === name)
    if (!command) throw new Error(`Unexpected command: ${name}`)
    return command
  })
  const config = spyOn(loader, 'readSkyConfigFile').mockReturnValue({
    text: '{}',
    parsed: {
      ai: {
        models: { strong: '', fast: '', transcription: '' },
        roles: { balanced: 'weekly-choice' },
        taskAssignments: {
          'daily-summary': { kind: 'preset', value: 'daily-choice' },
          'meeting-summary': { kind: 'preset', value: 'meeting-choice' },
          'weekly-summary': { kind: 'role', value: 'balanced' },
        },
      },
    },
  })
  const writeups: unknown[] = []
  const transcript = spyOn(TranscriptSummary.prototype, 'run').mockImplementation(async ({ args }) => {
    writeups.push([args.model, args.effort])
    return CommandResult.fail('Stop before transcription')
  })
  try {
    await withDayNotebook(async ({ tasks }) => {
      // Missing presets fail at lookup, before reading notebook context or invoking a provider.
      const day = new PlainDate('2031-03-14')
      const daily = await tasks.run('summary:day', { day })
      const weekly = await tasks.run('summary:week', { week: '2031-W10' })
      const explicit = await tasks.run('summary:day', { day, model: 'one-run' })
      const meeting = { fromText: 'true', category: 'Professional', when: new PlainDateTime('2031-03-14T10:00') }
      await tasks.run('meeting:new', meeting)
      await tasks.run('meeting:new', { ...meeting, model: 'one-run', effort: 'low' })
      assert({
        given: 'a daily pin, a weekly role, a meeting pin, and explicit command overrides',
        should: 'use the task selection for ordinary runs and forward the explicit meeting effort only for that run',
        actual: [
          daily.message?.includes('"daily-choice"'),
          weekly.message?.includes('"weekly-choice"'),
          explicit.message?.includes('"one-run"'),
          writeups,
        ],
        expected: [
          true,
          true,
          true,
          [
            ['meeting-choice', undefined],
            ['one-run', 'low'],
          ],
        ],
      })
    })
  } finally {
    transcript.mockRestore()
    config.mockRestore()
    lookup.mockRestore()
  }
})
