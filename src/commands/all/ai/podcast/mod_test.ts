import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import type { MakePodcastOptions, PodcastEpisode } from '#lib/podcast/episode.ts'
import type { PodcastScript } from '#lib/podcast/script.ts'
import type { SecretEntry } from '#lib/secrets/types.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import AiPodcastTask, { lengthOf } from './mod.ts'

const KEY: SecretEntry = { type: 'secret', schema: '1', created: '2031-03-16', updated: '2031-03-16', val: 'test-key' }

const SCRIPT = ['# Atlas', 'A: How did the launch go?', 'B: Better than the plan said.', '# Next', 'A: And now?'].join(
  '\n',
)

interface Recorded {
  script: PodcastScript
  options: MakePodcastOptions
}

/** Run the command with the recording step replaced; `record` stands in for the call to Google. */
async function runPodcast(
  args: { script: string; title: string; out?: string },
  record: (script: PodcastScript, options: MakePodcastOptions) => Promise<PodcastEpisode>,
  secrets: Record<string, SecretEntry> = { 'gemini/main': KEY },
) {
  const desktop = await mkdtemp(path.join(tmpdir(), 'sky-podcast-command-test-'))
  const context = CommandContext.test(
    { ...config, DIR_OUTPUT: desktop },
    // No key in the environment: only the test's own keychain says whether there is one.
    { notebookNow: new ZonedDateTime('2031-03-16T09:14:00', 'UTC'), secrets },
  )
  const real = AiPodcastTask.record
  AiPodcastTask.record = record
  try {
    const result = await new AiPodcastTask().run({
      args: { out: undefined, ...args },
      context,
      tasks: new CommandService(context),
      rawArgs: { _: [] },
    })
    return { result, desktop }
  } finally {
    AiPodcastTask.record = real
    await rm(desktop, { recursive: true, force: true })
  }
}

test('ai:podcast - a script is recorded and the episode is described back', async () => {
  let seen: Recorded | undefined
  const { result, desktop } = await runPodcast(
    { script: SCRIPT, title: 'Atlas in review' },
    async (script, options) => {
      seen = { script, options }
      options.onPart?.(1, 2)
      return {
        path: path.join(options.dir, `${options.stem}.m4a`),
        seconds: 380.4,
        parts: [{ title: 'Atlas', start: 0 }],
      }
    },
  )
  assert({
    given: 'a script in two parts and a title',
    should: 'name the file by the notebook’s date and time and the title, on the Desktop',
    actual: [seen?.options.dir === desktop, seen?.options.stem],
    expected: [true, '2031-03-16_091400_Atlas-in-review'],
  })
  assert({
    given: 'the script',
    should: 'reach the recording step read into its parts',
    actual: seen?.script.parts.map((part) => [part.title, part.turns.length]),
    expected: [
      ['Atlas', 2],
      ['Next', 1],
    ],
  })
  assert({
    given: 'a finished recording',
    should: 'give back the file, the title and the length as a person says it',
    actual: result.data,
    expected: {
      path: path.join(desktop, '2031-03-16_091400_Atlas-in-review.m4a'),
      seconds: 380.4,
      parts: [{ title: 'Atlas', start: 0 }],
      title: 'Atlas in review',
      length: '6 min 20 s',
    },
  })
})

test('ai:podcast - a script escaped twice, or typed at a terminal, is read by its line breaks', async () => {
  let turns = 0
  await runPodcast({ script: 'A: One.\\nB: Two.\\nA: Three.', title: 'Short' }, async (script, options) => {
    turns = script.parts[0]!.turns.length
    return { path: path.join(options.dir, 'x.m4a'), seconds: 3, parts: [] }
  })
  assert({
    given: 'line breaks sent as the two characters backslash and n',
    should: 'read three turns',
    actual: turns,
    expected: 3,
  })
})

test('ai:podcast - a folder to save in is used in place of the Desktop', async () => {
  let dir = ''
  await runPodcast({ script: SCRIPT, title: 'Atlas', out: '/tmp/atlas-episodes' }, async (_script, options) => {
    dir = options.dir
    return { path: path.join(options.dir, 'x.m4a'), seconds: 3, parts: [] }
  })
  assert({ given: 'an out folder', should: 'save there', actual: dir, expected: '/tmp/atlas-episodes' })
})

test('ai:podcast - a script that cannot be recorded fails before anything is sent', async () => {
  let recorded = false
  const record = async (): Promise<PodcastEpisode> => {
    recorded = true
    return { path: '', seconds: 0, parts: [] }
  }
  const bad = await runPodcast({ script: 'Narrator: Welcome.', title: 'Atlas' }, record)
  assert({
    given: 'a line with no host',
    should: 'fail with what to change',
    actual: [bad.result.status, bad.result.message?.slice(0, 44), recorded],
    expected: ['fail', 'Line 1 does not start with "A:" or "B:": "Na', false],
  })
  const untitled = await runPodcast({ script: SCRIPT, title: '  ' }, record)
  assert({
    given: 'a blank title',
    should: 'ask for one',
    actual: [untitled.result.status, untitled.result.message, recorded],
    expected: ['fail', 'Give the episode a title, a few words long.', false],
  })
})

test('ai:podcast - a failed recording says why and that nothing was saved', async () => {
  const { result } = await runPodcast({ script: SCRIPT, title: 'Atlas' }, async () => {
    throw new Error('Part 2 of 2 ("Next") could not be recorded: API key not valid. Please pass a valid API key.')
  })
  assert({
    given: 'the voice model refusing a part',
    should: 'pass its reason on with one full stop and say nothing was saved',
    actual: [result.status, result.message],
    expected: [
      'error',
      'Part 2 of 2 ("Next") could not be recorded: API key not valid. Please pass a valid API key. Nothing was saved.',
    ],
  })
})

test('ai:podcast - lengths read as a person says them', () => {
  assert({
    given: 'under a minute, whole minutes, and minutes with seconds',
    should: 'drop the part that is zero',
    actual: [lengthOf(46.9), lengthOf(360), lengthOf(380.4), lengthOf(59.6)],
    expected: ['47 s', '6 min', '6 min 20 s', '1 min'],
  })
})
