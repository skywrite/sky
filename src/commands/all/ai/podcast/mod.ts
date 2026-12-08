import * as os from 'node:os'
import * as path from 'node:path'
import { AIChatTool } from '#commands/lib/AIChatTool.ts'
import { ArgOrFlag, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { type EpisodePart, makePodcast, type MakePodcastOptions } from '#lib/podcast/episode.ts'
import {
  EPISODE_WORDS_MAX,
  minutesOf,
  parsePodcastScript,
  PART_WORDS_MAX,
  PodcastScriptError,
  WORDS_A_MINUTE,
} from '#lib/podcast/script.ts'
import { slugify } from '#lib/string/mod.ts'
import { logAIError } from '#shared/ai/errorLog.ts'
import { hasKey } from '#shared/ai/keychainAuthFetch.ts'
import { GEMINI_SECRET } from '#shared/ai/llm/geminiProvider.ts'

const params = {
  script: ArgOrFlag.string(
    'The whole conversation, written out. One turn per line, each starting "A:" or "B:". A line starting with "# " names a new part.',
    { short: 's', required: true },
  ),
  title: Flag.string("The episode's title, a few words, as the person will see it", { short: 't', required: true }),
  out: Flag.string('Folder to save in (default: the Desktop)', { short: 'o' }),
}

type Params = InferParams<typeof params>
type Result = {
  path: string
  title: string
  /** How long the episode runs, in seconds */
  seconds: number
  /** The same, as a person says it: "6 min 20 s" */
  length: string
  /** The named parts and the second each starts at; empty when the script had no headings */
  parts: EpisodePart[]
}

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'ai:podcast': { params: Params; result: Result }
  }
}

const expandHome = (folder: string) => (folder.startsWith('~/') ? path.join(os.homedir(), folder.slice(2)) : folder)

/** "45 s", "6 min", "6 min 20 s". */
export function lengthOf(seconds: number): string {
  const whole = Math.round(seconds)
  const minutes = Math.floor(whole / 60)
  const rest = whole % 60
  if (minutes === 0) return `${rest} s`
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`
}

// Makes a new file and never replaces one, so it runs without a go.
@AIChatTool({ needsApproval: false })
export default class AiPodcastTask extends Command {
  /** The recording step; a test puts its own in place of the call to Google. */
  static record: (
    script: ReturnType<typeof parsePodcastScript>,
    options: MakePodcastOptions,
  ) => ReturnType<typeof makePodcast> = makePodcast

  static override description: CommandDescription = {
    name: 'ai:podcast',
    description:
      'Make a podcast episode: two hosts talking, recorded from a script you write, saved as an audio file the person plays in Sky Made. ' +
      'This tool only records. First gather the material with your other tools, then write the whole conversation yourself and pass it as script. ' +
      'Format: one turn per line, each starting "A:" or "B:". A is the host who asks, reacts and pushes back; B is the host who knows the material and explains it. ' +
      'Where the subject changes, start a line with "# " and a few words naming the new part: the player lists the parts and jumps to them. A short episode needs no parts. ' +
      'Write for the ear: short spoken sentences, contractions, hosts who react to each other. Every line is spoken aloud, so no narrator, no music or stage directions, no lists or links. ' +
      'The hosts and the show have no names: do not introduce them. Say only what the material supports; never invent a fact, a name or a number. ' +
      'For the rare line that needs it, put a few words of delivery in parentheses after the letter, as in "A (amused):". Sounds go inside the line as <laugh>, <sigh>, <short pause>. ' +
      `About ${WORDS_A_MINUTE} words is a minute. Unless the person asks for a length, write 4 to 8 minutes. ` +
      `A part can hold ${PART_WORDS_MAX.toLocaleString('en-US')} words and an episode ${EPISODE_WORDS_MAX.toLocaleString('en-US')}, about ${minutesOf(EPISODE_WORDS_MAX)} minutes. ` +
      'Returns the audio file, its length, and where each part starts. Tell the person the title and length. ' +
      'The reply already shows a player for the episode, and Sky Made keeps it: do not add a link to the file.',
    descriptionLong: [
      'Records a two-host conversation with Google speech voices and saves it as one audio file.',
      'The script is one turn per line: "A:" for the host who asks, "B:" for the host who answers.',
      'A line starting with "# " names a part. Each part is recorded on its own and the parts are',
      'joined, so a part can be jumped to and a long script is not held to one recording.',
      'A delivery note can follow the letter in parentheses: "A (amused): That is honest."',
      'Saves to the Desktop (or --out) as .m4a, or .wav where no converter is at hand.',
      'An existing file is never replaced: a taken name gets a -2, -3… suffix.',
      'Uses the host voices saved in Settings › AI › Speech & audio › Podcasts (Aoede and Zubenelgenubi initially).',
      'Needs a Gemini API key (Settings › Connections › Gemini).',
    ],
    usage: [
      'sky ai:podcast "A: So, how did the Atlas launch go?\\nB: Better than the plan said." -t "Atlas launch"',
      'sky ai:podcast --script "$(cat atlas-script.txt)" -t "Atlas in review" -o ~/Downloads',
    ],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output } = context
    const title = args.title?.trim()
    if (!title) return CommandResult.fail('Give the episode a title, a few words long.')

    let script: ReturnType<typeof parsePodcastScript>
    try {
      // A script typed at a terminal, or escaped twice by a model, carries its line breaks as the
      // two characters `\n`.
      script = parsePodcastScript((args.script ?? '').replaceAll('\\n', '\n'))
    } catch (error) {
      if (error instanceof PodcastScriptError) return CommandResult.fail(error.message)
      throw error
    }
    if (!(await hasKey(context.secrets, GEMINI_SECRET))) {
      return CommandResult.fail(
        "No Gemini API key. The hosts' voices are Google's: add a key under Settings › Connections › Gemini, then make the episode again.",
      )
    }

    const now = context.notebookNow
    // Notebook time has minute precision; the seconds field of the name is kept at zero.
    const stamp = `${now.time.replace(':', '').padStart(4, '0')}00`
    const slug = slugify(title, { preserveCase: true, suggestedLength: 60 }) || 'Podcast'
    const parts = script.parts.length
    output.log(
      parts > 1
        ? `Recording ${parts} parts, about ${minutesOf(script.words)} min in all…`
        : `Recording about ${minutesOf(script.words)} min…`,
    )
    try {
      const episode = await AiPodcastTask.record(script, {
        dir: args.out ? expandHome(args.out) : context.config.DIR_OUTPUT,
        stem: `${now.date}_${stamp}_${slug}`,
        signal: context.signal,
        onPart: (done, total) => {
          if (total > 1) output.log(`Recorded part ${done} of ${total}`)
        },
      })
      const length = lengthOf(episode.seconds)
      output.log(`Saved ${length} to ${episode.path}`)
      return CommandResult.success({ ...episode, title, length })
    } catch (error) {
      if (context.signal?.aborted) return CommandResult.error('The recording was stopped. Nothing was saved.')
      // The provider's own sentence may or may not end with a full stop.
      const message = (error as Error).message.replace(/[.\s]+$/, '')
      await logAIError({ source: 'ai:podcast', stage: 'record', message })
      return CommandResult.error(`${message}. Nothing was saved.`)
    }
  }
}
