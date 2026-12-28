import { spyOn } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import AudioTranscriptCleanTask from '#commands/all/audio/transcript/clean.ts'
import * as runs from '#commands/all/audio/transcript/lib/transcriptRun.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import { runCommand } from '#commands/lib/core/runCommand.ts'
import type { MeetingDraft } from '#commands/lib/prompt/Prompter.ts'
import { CommandPlatform, CommandResult } from '#commands/mod.ts'
import * as config from '#config'
import * as facts from '#lib/notebook/enrich/distillPersonFacts.ts'
import * as owner from '#lib/notebook/enrich/owner.ts'
import * as documents from '#lib/service/documents.ts'
import { readDay } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import * as routes from './lib/actionItemRoutes.ts'

test('the meeting write-up answer controls both the actual day list and the action review', async () => {
  const root = await mkdtemp('/tmp/sky-meeting-category-')
  const when = PlainDateTime.fromString('2031-04-05 09:30')
  const runOptions = { dir: path.join(root, 'runs'), now: () => when.toString() }
  const transcript = 'Welcome back. The slides are up. We agreed to ship the new version.'
  const writeup = 'The team approved the Atlas release.'
  const title = 'Atlas release'
  const who = ['Jane Doe']
  const mocks = [
    spyOn(runs, 'runOptionsFor').mockReturnValue(runOptions),
    spyOn(AudioTranscriptCleanTask.prototype, 'run').mockImplementation(async ({ args }) =>
      CommandResult.success({
        cleanedText: transcript,
        who,
        rel: [],
        durationMinutes: 15,
        audioFilePath: null,
        transcriptFilePath: null,
        outputPath: null,
        appliedCount: 0,
        skippedCount: 0,
        summary: '',
        run: args.run ?? null,
      }),
    ),
    spyOn(owner, 'ownerExclusionSet').mockResolvedValue(new Set()),
    spyOn(documents, 'fetchPeopleIndex').mockResolvedValue([]),
    spyOn(facts, 'distillPersonFactsFromText').mockResolvedValue(undefined),
    spyOn(routes, 'planningThrough').mockReturnValue(when.plainDate.ymd),
    spyOn(routes, 'countWaiting').mockResolvedValue(0),
  ]
  try {
    for (const category of ['Personal', 'Professional'] as const) {
      const base = path.join(root, category)
      const time = path.join(base, 'time')
      const context = CommandContext.test(
        { ...config, DIR_BASE: base, DIR_TIME: time, DIR_DAY_ATTACHMENTS: path.join(base, 'data') },
        { notebookNow: new ZonedDateTime(when.toString(), 'UTC') },
      ).fork({ platform: CommandPlatform.Server })
      const io = spyOn(documents, 'serviceDocumentIO').mockReturnValue({
        read: async (file) => ({ path: file, version: 1, content: await readFile(path.join(base, file), 'utf8') }),
        save: async () => {
          throw new Error('No tasks should be accepted')
        },
      })
      const run = await runs.TranscriptRun.open('mock-review', runOptions)
      await run.put('writeup', { summary: writeup })
      await run.put('extract', {
        title,
        time: when.toString(),
        durationMinutes: 15,
        medium: 'Zoom',
        who,
        rel: [],
        from: null,
        to: null,
        actionItems: [],
      })
      const drafts: MeetingDraft[] = []
      const prompts: string[] = []
      const initial = category === 'Personal' ? 'Professional' : 'Personal'
      try {
        const events = runCommand('meeting:new', {
          context,
          args: {
            fromText: path.join(base, 'recap.txt'),
            when,
            run: run.key,
            category: `${initial} Complete`,
            noAutoRel: true,
            noAutoTag: true,
          },
          meetingCategory: async (draft) => {
            drafts.push(draft)
            return { guess: { category: initial, confidence: 0.95 }, picked: null }
          },
        })
        let step = await events.next()
        while (!step.done) {
          const event = step.value
          if (event.type === 'prompt') {
            prompts.push(event.request.kind)
            if (JSON.stringify(event.request).includes(transcript))
              throw new Error('Transcript leaked into the question')
            event.reply(event.request.kind === 'meeting-review' ? { corrections: '', category } : null)
          }
          step = await events.next()
        }
        if (!step.value.ok) throw new Error(step.value.message)
        const day = await readDay(when.plainDate, time)
        assert({
          given: `a cached write-up with a ${initial} suggestion overridden to ${category}`,
          should: 'send the prepared draft once, file under the choice and offer tasks only for Professional',
          actual: [
            drafts,
            prompts,
            day.lists.filter((l) => l.items.some((item) => item.includes(title))).map((l) => l.title),
          ],
          expected: [
            [{ title, when: when.toString(), who, transcript, writeup }],
            category === 'Professional' ? ['meeting-review', 'place'] : ['meeting-review'],
            [`${category} Complete`],
          ],
        })
      } finally {
        io.mockRestore()
      }
    }
  } finally {
    for (const mock of mocks) mock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
