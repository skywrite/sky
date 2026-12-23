/**
 * A message filed under the day: typed in, dictated as a recording, read
 * off screenshots of the conversation, or read out of its text. The
 * pipelines ask their questions through `context.prompt` — the terminal
 * answers with a prompt, the web's import page with a form — and report
 * their steps through `output.plan` and `output.stage`, so a host can draw
 * the work as it happens.
 */

import { copyFile, mkdir, rename, stat, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import colors from 'picocolors'
import { desktopFilesByExt } from '#commands/all/audio/transcript/lib/desktopFiles.ts'
import { isRtf } from '#commands/all/audio/transcript/lib/plainText.ts'
import { clearTranscriptRun, sha256Of } from '#commands/all/audio/transcript/lib/transcriptRun.ts'
import { validateAnyArgFlagExists } from '#commands/cli/mod.ts'
import {
  ArgOrFlag,
  categoryComplete,
  Command,
  CommandPlatform,
  CommandResult,
  Flag,
  whenNBTime,
} from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { isIMessage, notebookMessageDayCategorizer } from '#lib/messageDayCategory.ts'
import { DayDirFileWriter, messageFileName, writeDayItems } from '#lib/nbfs/mod.ts'
import withDayWrite from '#lib/nbfs/withDayWrite.ts'
import { copyFileDedup } from '#lib/notebook/attachments.ts'
import { imageCreationStamp, imageFileName, imageSummary } from '#lib/notebook/imageName.ts'
import openEditor from '#lib/shell/openEditor.ts'
import slugify from '#lib/string/slugify.ts'
import { exists, readTextFile } from '#shared/fs/mod.ts'
import { AboutMeDocument } from '#shared/models/AboutMe/mod.ts'
import MessageDocument from '#shared/models/Message/mod.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import { extractTypedTime, labelledTimeRaw } from '#universal/dates/extractTypedTime.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { applyParticipantCorrections, extractTypedParticipants } from './_lib/applyCorrections.ts'
import { conversationTo, formatAudioConversation, summarizeAudioConversation } from './_lib/audioConversation.ts'
import {
  extractMessageFromImage,
  isOwnerLabel,
  nameTheOwner,
  renderDialogue,
  senderSummary,
} from './_lib/extractFromImage.ts'
import { extractMessageFromText } from './_lib/extractFromText.ts'
import { recordFiledClips } from './_lib/filedAudioClips.ts'
import { findScreenshotsOnDesktop } from './_lib/findScreenshotOnDesktop.ts'
import { parseCorrections } from './_lib/parseCorrections.ts'

function relativeAge(nowMs: number, filePath: string): string {
  // Parse macOS screenshot timestamp from filename (e.g. "Screenshot 2026-02-24 at 3.45.12 PM")
  const match = path.basename(filePath).match(/(\d{4}-\d{2}-\d{2}) at (\d{1,2})\.(\d{2})\.(\d{2})\s*(AM|PM)?/i)
  if (match) {
    let hours = parseInt(match[2])
    const minutes = parseInt(match[3])
    const ampm = match[5]
    if (ampm) {
      if (ampm.toUpperCase() === 'PM' && hours !== 12) hours += 12
      if (ampm.toUpperCase() === 'AM' && hours === 12) hours = 0
    }
    const d = new Date(`${match[1]}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${match[4]}`)
    const diffMs = nowMs - d.getTime()
    return formatDuration(diffMs)
  }
  return ''
}

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

/**
 * Whether the source file moves into the day's attachments. The terminal
 * asks: the file is the person's own, wherever they keep it. A host that
 * staged an upload keeps nothing else, so there it always moves. Nobody
 * there to answer: it stays where it is.
 */
async function keepWithDay(context: CommandArgs['context'], message: string): Promise<boolean> {
  if (context.platform === CommandPlatform.Server) return true
  if (!context.prompt.interactive) return false
  return (await context.prompt.confirm({ message })) ?? false
}

/**
 * The owner's name from the About-me profile (Settings > Me), which their own
 * side of a conversation files under. Undefined until the profile has one:
 * the extractors then fall back to "Me", and the check step says so.
 */
async function ownerName(aboutMePath: string): Promise<string | undefined> {
  try {
    return AboutMeDocument.fromMarkdown(await readTextFile(aboutMePath)).fullName || undefined
  } catch {
    return undefined
  }
}

/**
 * The conversation's text for --from-text: the file named, or the newest
 * .txt on the Desktop. The flag owns .txt — a conversation saved as RTF is
 * refused with the one-liner that converts it, never unwrapped here.
 */
async function readConversationText(
  flag: string,
  output: CommandArgs['context']['output'],
): Promise<{ path: string; text: string } | { error: string }> {
  // A valueless --from-text gives boolean true at runtime
  let textPath: string
  if (typeof flag === 'string' && flag !== 'true') {
    textPath = path.resolve(flag)
  } else {
    const found = await desktopFilesByExt(['.txt'])
    if (found.length === 0) {
      return { error: 'No .txt file found on Desktop. Specify a path: --from-text /path/to/conversation.txt' }
    }
    textPath = found[0].path
    output.log(colors.cyan(`Found: ${path.basename(textPath)}`))
  }
  const name = path.basename(textPath)
  if (path.extname(textPath).toLowerCase() !== '.txt') {
    return {
      error: `--from-text requires a .txt file, got: ${name} — convert it first: textutil -convert txt "${textPath}"`,
    }
  }
  if (!(await exists(textPath))) return { error: `File not found: ${textPath}` }
  const text = await readTextFile(textPath)
  if (isRtf(text))
    return { error: `--from-text: ${name} is RTF, not plain text — convert it first: textutil -convert txt` }
  if (!text.trim()) return { error: `--from-text: ${name} is empty` }
  return { path: textPath, text }
}

const params = {
  to: ArgOrFlag.string('Channel or person', { short: 't' }),
  from: Flag.string('Who the communication was from', { short: 'f' }),
  summary: Flag.string('Summary of message', { short: 's' }),
  medium: Flag.string('Communication medium e.g. WhatsApp, iMessage, etc', { short: 'm' }),
  fromImage: Flag.string('Path(s) to screenshot(s), comma-separated, or omit path to search Desktop', {
    short: 'i',
    optional: true,
  }),
  fromAudio: Flag.string('Path to audio file, or omit path to search Desktop', { optional: true }),
  fromAudioTurns: Flag.stringArray('Ordered audio files from one conversation, one turn per file', {
    optional: true,
  }),
  audioSpeakers: Flag.stringArray('Who speaks in each audio file, in the same order as --from-audio-turns', {
    optional: true,
  }),
  fromText: Flag.string('Path to a .txt of the conversation, or omit path to use the newest .txt on the Desktop', {
    optional: true,
  }),
  aiContext: Flag.string('Additional context for AI extraction from screenshots or text', { optional: true }),
  when: whenNBTime(),
  category: categoryComplete(),
  fresh: Flag.bool('Start over: forget what an earlier run of the recording already produced', { default: false }),
}

type Params = InferParams<typeof params>
/** Where the message was filed, absolute: the day it went under is the pipeline's, not the caller's. */
type Result = { filePath: string }

export default class MessageNewTask extends Command {
  static override description: CommandDescription = {
    name: 'message:new',
    description: 'Create new communication.',
    params,
    postProcess: [validateAnyArgFlagExists('to', 'from', 'fromImage', 'fromAudio', 'fromAudioTurns', 'fromText')],
  }

  async run({ args, context, tasks, rawArgs }: CommandArgs<Params>): Promise<CommandResult<Result>> {
    const { output, config, prompt } = context
    let { when, to, from, medium, summary, category, fromImage, fromAudio, fromText, aiContext } = args
    if ([fromAudio, args.fromAudioTurns, fromImage, fromText].filter((flag) => flag !== undefined).length > 1) {
      return CommandResult.fail('Use only one of --from-audio, --from-audio-turns, --from-image or --from-text')
    }
    let body: string | undefined
    let attachmentFiles: string[] = []
    let audioRel: string[] | undefined
    /** Fingerprints of the dropped clips, recorded in state once the conversation is filed */
    let clipHashes: string[] | undefined
    /** The pipeline's run record, forgotten once the message is filed */
    let runKey: string | null = null

    const audioConversation = args.fromAudioTurns !== undefined
    if (audioConversation) {
      const files = args.fromAudioTurns!
      clipHashes = await Promise.all(files.map(sha256Of))
      let speakers = args.audioSpeakers?.map((name) => name.trim())
      if (!speakers && files.length === 1 && from) speakers = [from.trim()]
      if (!speakers && prompt.interactive) {
        speakers = []
        for (const file of files) {
          const name = await prompt.text({ message: `Who's speaking in ${path.basename(file)}?` })
          if (name === null) return CommandResult.fail('Cancelled')
          speakers.push(name.trim())
        }
      }
      if (
        !files.length ||
        !speakers ||
        speakers.length !== files.length ||
        speakers.some((name) => !name || name.length > 200 || /[\r\n]/.test(name))
      ) {
        return CommandResult.fail("Enter who's speaking in each audio file with --audio-speakers.")
      }
      // One clip is a message to someone: ask who, when nobody said. A
      // conversation's other speakers say it themselves, once from is known.
      if (files.length === 1 && !to && prompt.interactive) {
        const name = await prompt.text({ message: 'Who is it to?', placeholder: 'Name' })
        if (name === null) return CommandResult.fail('Cancelled')
        if (name.trim()) to = name.trim()
      }
      output.plan([
        { id: 'transcribe', label: 'Transcribing' },
        { id: 'names', label: 'Checking names' },
        { id: 'paragraphs', label: 'Formatting message' },
        ...(!summary ? [{ id: 'summary', label: 'Summarizing conversation' }] : []),
        { id: 'file', label: 'Filing' },
      ])
      const cleaned = await tasks.run('audio:transcript:clean', {
        fromAudioTurns: args.fromAudioTurns,
        fresh: args.fresh,
        save: false,
        output: undefined,
      })
      if (!cleaned.ok || !cleaned.data) {
        return CommandResult.fail(`Audio transcription failed: ${cleaned.message}`)
      }
      if (context.signal?.aborted) return CommandResult.fail('Cancelled')
      runKey = cleaned.data.run
      output.stage('paragraphs', 'Formatting message')
      body = await formatAudioConversation(cleaned.data.cleanedText, speakers, { signal: context.signal })
      if (!from) from = speakers[0]
      if (!to) to = conversationTo(speakers, from)
      if (!medium) medium = 'iMessage Audio'
      // A label for the day link; the message body is the conversation itself.
      if (!summary) {
        output.stage('summary', 'Summarizing conversation')
        summary = await summarizeAudioConversation(cleaned.data.cleanedText, speakers, { signal: context.signal })
      }
      if (cleaned.data.rel.length > 0) audioRel = cleaned.data.rel
    }

    // --from-audio pipeline: transcribe → clean → summarize (via audio:transcript:summary)
    const useAudioPipeline = fromAudio !== undefined

    if (useAudioPipeline) {
      // The steps ahead, in the words a person reads; the transcript pipeline
      // reports the first three by the same ids as it reaches them.
      output.plan([
        { id: 'transcribe', label: 'Transcribing' },
        { id: 'names', label: 'Checking names' },
        { id: 'writeup', label: 'Writing it up' },
        { id: 'file', label: 'Filing' },
      ])
      const summaryResult = await tasks.run('audio:transcript:summary', {
        fromAudio,
        template: 'audio-message',
        fresh: args.fresh,
        when: rawArgs.when !== undefined ? args.when.toString() : undefined,
      })
      if (!summaryResult.ok || !summaryResult.data) {
        return CommandResult.fail(`Audio pipeline failed: ${summaryResult.message}`)
      }
      if (context.signal?.aborted) return CommandResult.fail('Cancelled')

      const data = summaryResult.data
      runKey = data.run

      // Apply extracted metadata (summary already prompted for corrections)
      if (!from) from = data.from || (data.who.length > 0 ? data.who[0] : undefined)
      if (!to) to = data.to || (data.who.length > 1 ? data.who[1] : undefined)
      if (!summary) summary = data.title
      if (data.rel.length > 0) audioRel = data.rel
      if (data.medium && !medium) medium = data.medium
      if (data.time) when = new PlainDateTime(data.time)

      body = data.body

      // Ask for the medium when nothing named it and someone is there to answer.
      if (!medium && prompt.interactive) {
        const selected = await prompt.select({
          message: 'Which messaging medium?',
          options: [
            { value: 'In Person', label: 'In Person' },
            { value: 'Phone', label: 'Phone' },
            { value: 'WhatsApp', label: 'WhatsApp' },
            { value: 'iMessage Audio', label: 'iMessage Audio' },
            { value: 'Voice Memo', label: 'Voice Memo' },
          ],
        })
        if (selected === null) return CommandResult.fail('Cancelled')
        medium = selected
      }
    }

    // --from-image / --from-text pipelines: the conversation read off
    // screenshots of it, or out of its text
    const useImagePipeline = fromImage !== undefined
    const useTextPipeline = fromText !== undefined

    if (useImagePipeline || useTextPipeline) {
      // 1. Read the text, or resolve image path(s) (valueless --from-image gives boolean true at runtime)
      const hasExplicitPath = typeof fromImage === 'string' && fromImage !== 'true'
      let imagePaths: string[] = []
      let conversation: { path: string; text: string } | null = null
      if (useTextPipeline) {
        const read = await readConversationText(fromText, output)
        if ('error' in read) return CommandResult.fail(read.error)
        conversation = read
      } else if (hasExplicitPath) {
        imagePaths = fromImage
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => path.resolve(s))
        if (imagePaths.length === 0) {
          return CommandResult.fail('No image path given: --from-image /path/a.png,/path/b.png')
        }
      } else {
        output.log(colors.gray('No image path specified, searching Desktop...'))
        const found = await findScreenshotsOnDesktop()
        if (found.length === 0) {
          return CommandResult.fail('No screenshot found on Desktop. Specify a path: --from-image /path/to/image.png')
        }

        if (found.length === 1) {
          imagePaths = found
          output.log(colors.cyan(`Found: ${path.basename(found[0])}`))
        } else {
          const now = Date.now()
          const selected = await prompt.multiselect({
            message: 'Select screenshots to include (space to toggle, enter to confirm)',
            options: found.map((fp) => ({
              value: fp,
              label: path.basename(fp),
              hint: relativeAge(now, fp),
            })),
          })
          if (selected === null) return CommandResult.fail('Cancelled')
          if (selected.length === 0) return CommandResult.fail('No screenshots selected.')
          imagePaths = selected
        }
      }

      for (const ip of imagePaths) {
        if (!(await exists(ip))) {
          return CommandResult.fail(`File not found: ${ip}`)
        }
      }

      // Send screenshots in capture order — multiselect returns toggle order
      if (imagePaths.length > 1) {
        const withMtime = await Promise.all(
          imagePaths.map(async (ip) => ({ ip, mtime: (await stat(ip)).mtimeMs ?? 0 })),
        )
        withMtime.sort((a, b) => a.mtime - b.mtime)
        imagePaths = withMtime.map((x) => x.ip)
      }

      // 2. Read the conversation off the screenshot(s), or out of the text
      const label = conversation
        ? 'conversation'
        : imagePaths.length === 1
          ? 'screenshot'
          : `${imagePaths.length} screenshots`
      output.plan([
        { id: 'read', label: `Reading the ${label}` },
        { id: 'check', label: 'Checking it with you' },
        { id: 'file', label: 'Filing' },
      ])
      output.stage('read', `Reading the ${label}`)
      output.log(
        colors.gray(
          conversation
            ? `Reading the conversation in ${path.basename(conversation.path)}...`
            : `Extracting conversation from ${label}...`,
        ),
      )
      const participants = [from, to].filter(Boolean)
      const hints = [
        participants.length > 0
          ? `Known participant name(s): ${participants.join(', ')}. Use these exact names for the matching senders.`
          : '',
        aiContext ?? '',
      ].filter(Boolean)
      const extractOptions = { aiContext: hints.length > 0 ? hints.join(' ') : undefined, now: `${when}` }
      // The prompts name the owner's side from the profile; a "Me" the model
      // wrote anyway is renamed here, so the label never reaches the file.
      const owner = await ownerName(config.FILE_ABOUT_ME as string)
      const extraction = nameTheOwner(
        conversation
          ? await extractMessageFromText(conversation.text, extractOptions)
          : await extractMessageFromImage(imagePaths, extractOptions),
        owner,
      )
      if (context.signal?.aborted) return CommandResult.fail('Cancelled')

      // 3. Apply extracted values (CLI flags override AI)
      from = from || extraction.from || undefined
      to = to || extraction.to || undefined
      summary = summary || extraction.summary
      let messages = extraction.messages

      // A stated timestamp beats the clock: `when` defaults to now, which is when
      // the screenshot or the text got filed, not when the conversation happened. rawArgs is
      // the parse before defaults are applied, so a `when` key there means the user
      // typed --when and meant it — that always wins over what the model read.
      if (extraction.when && rawArgs.when === undefined) {
        when = new PlainDateTime(extraction.when)
      }

      // 4. Resolve medium: CLI flag > AI detection > a question, when someone is there
      if (!medium && extraction.platform) {
        medium = extraction.platform
      }

      if (!medium && prompt.interactive) {
        const selected = await prompt.select({
          message: 'Which messaging platform?',
          options: [
            { value: 'WhatsApp', label: 'WhatsApp' },
            { value: 'Signal', label: 'Signal' },
            { value: 'iMessage', label: 'iMessage' },
            { value: 'Telegram', label: 'Telegram' },
            { value: 'Slack', label: 'Slack' },
            { value: 'LinkedIn Messages', label: 'LinkedIn Messages' },
          ],
        })
        if (selected === null) return CommandResult.fail('Cancelled')
        medium = selected
      }

      // 5. Show the conversation and what was read off it, then take correction
      // rounds until accepted — re-displaying after each round so a misapplied
      // correction is visible before anything is written.
      output.stage('check', 'Checking it with you')
      output.write(`\n${renderDialogue(messages)}\n`)
      const showExtracted = () => {
        output.log(colors.cyan('\n─── Extracted ───'))
        output.log(colors.white(`  From:     ${from ?? '(none)'}`))
        output.log(colors.white(`  To:       ${to ?? '(none)'}`))
        if (messages.length > 0) {
          output.log(colors.white(`  Senders:  ${senderSummary(messages)}`))
        }
        if (!owner && [from, to, ...messages.map((m) => m.sender)].some(isOwnerLabel)) {
          output.log(
            colors.gray('  Your messages read "Me". Set your name in Settings > Me > About me and they file under it.'),
          )
        }
        output.log(colors.white(`  Medium:   ${medium}`))
        output.log(colors.white(`  Summary:  ${summary ?? '(none)'}`))
        output.log(colors.white(`  When:     ${when}`))
        if (!conversation) output.log(colors.white(`  Images:   ${imagePaths.length}`))
        if (extraction.continuityNotes) {
          output.log(colors.yellow(`  Notes:    ${extraction.continuityNotes}`))
        }
        output.log(colors.cyan('─────────────────'))
      }
      showExtracted()

      let rounds = 0
      while (prompt.interactive) {
        const corrections = await prompt.text({
          message: rounds > 0 ? 'Anything else? (Enter to accept)' : 'Any corrections? (Enter to accept)',
          placeholder: owner
            ? 'e.g. medium: Signal, from: Alice, Sam is Sam Lee, when: 14:30'
            : 'e.g. medium: Signal, from: Alice, Me is Alice, when: 14:30',
        })
        if (!corrections) break
        rounds++

        output.log(colors.gray('Parsing corrections...'))

        // Explicitly typed when:/from:/to: are read here, not by the model — an
        // explicit value can't be normalized, reinterpreted as a sender rename,
        // or discarded on a model failure. Applied before the call so the model
        // sees the corrected state, and re-asserted after it (typed from/to via
        // applyParticipantCorrections) so nothing it returns can override them.
        const typedTime = extractTypedTime(corrections, context.notebookNow.date)
        if (typedTime) {
          when = new PlainDateTime(typedTime.hasDate ? typedTime.value : `${when.plainDate} ${typedTime.value}`)
          if (typedTime.yearInferred) {
            output.log(colors.gray(`  Typed time "${typedTime.raw}" read as ${typedTime.value}`))
          }
        } else {
          const rawTime = labelledTimeRaw(corrections)
          if (rawTime) {
            output.log(
              colors.yellow(
                `  Typed time "${rawTime}" isn't HH:MM, MM-DD HH:MM, or YYYY-MM-DD HH:MM — the AI will interpret it`,
              ),
            )
          }
        }
        const typed = extractTypedParticipants(corrections)
        if (typed.from !== undefined) from = typed.from
        if (typed.to !== undefined) to = typed.to

        const c = await parseCorrections({
          from,
          to,
          medium,
          summary,
          when: when.time,
          today: context.notebookNow.date,
          senders: [...new Set(messages.map((m) => m.sender))],
          corrections,
        })

        if (c.medium) medium = c.medium
        if (c.summary) summary = c.summary
        if (!typedTime && c.when) {
          // AI may return "HH:MM" or "YYYY-MM-DD HH:MM". Test for a leading
          // date rather than for a hyphen anywhere: a negative hour ("-7:56",
          // valid per docs/public/nbfs.md) carries one but has no date.
          const hasDate = /^\d{4}-\d{2}-\d{2}\b/.test(c.when)
          const dateTimeStr = hasDate ? c.when : `${when.plainDate} ${c.when}`
          when = new PlainDateTime(dateTimeStr)
        }

        const applied = applyParticipantCorrections({ from, to, messages }, typed, c)
        from = applied.from
        to = applied.to
        messages = applied.messages

        output.log(colors.green('Applied corrections.'))
        showExtracted()
      }
      if (context.signal?.aborted) return CommandResult.fail('Cancelled')

      body = renderDialogue(messages)

      // 6. The screenshots, or the text, go with the message
      const sources = conversation ? [conversation.path] : imagePaths
      const moveLabel = conversation
        ? `Move ${path.basename(conversation.path)} to attachments?`
        : imagePaths.length === 1
          ? 'Move screenshot to attachments?'
          : 'Move screenshots to attachments?'
      if (await keepWithDay(context, moveLabel)) {
        const messageDate = when.plainDate
        const whoStr = from && to ? `${from}-to-${to}` : from || to || ''
        const whoSlugPart = whoStr ? `_${slugify(whoStr, { preserveCase: true })}` : ''
        const summarySlugPart = summary
          ? `_${slugify(summary as string, { preserveCase: true, suggestedLength: 40 })}`
          : ''
        const attachDir = path.join(config.DIR_DAY_ATTACHMENTS as string, dayAttachmentsDir(messageDate))
        await mkdir(attachDir, { recursive: true })
        const imageName = conversation ? null : await imageSummary(summary ?? '', body, { signal: context.signal })
        const imageStamp = imageCreationStamp()

        for (let i = 0; i < sources.length; i++) {
          const ip = sources[i]
          const ext = path.extname(ip)
          const indexSuffix = sources.length > 1 ? `_${i + 1}` : ''
          let newFileName = imageName
            ? imageFileName(imageStamp, imageName, ext, sources.length > 1 ? i + 1 : undefined)
            : `${messageDate}_${slugify(medium as string, {
                preserveCase: true,
              })}${whoSlugPart}${summarySlugPart}${indexSuffix}${ext}`

          if (imageName) {
            const copied = await copyFileDedup(ip, attachDir, newFileName)
            if (!copied) return CommandResult.fail(`File not found: ${ip}`)
            newFileName = copied
            // An existing day attachment may still be referenced by another note.
            if (path.dirname(path.resolve(ip)) !== path.resolve(attachDir)) await unlink(ip)
          } else
            await rename(ip, path.join(attachDir, newFileName)).catch(async () => {
              await copyFile(ip, path.join(attachDir, newFileName))
            })
          attachmentFiles.push(newFileName)
        }
        output.log(
          colors.gray(
            conversation
              ? `Moved ${path.basename(conversation.path)} to ${attachDir}\n`
              : `Moved ${attachmentFiles.length} screenshot(s) to ${attachDir}\n`,
          ),
        )
      }
    }

    // Validate medium is set
    if (!medium) {
      return CommandResult.fail('Missing required flag: --medium (-m)')
    }

    if (audioConversation || useAudioPipeline || useImagePipeline || useTextPipeline) output.stage('file', 'Filing')

    const date = when.plainDate

    let who = to || from || ''
    if (to && from) {
      who = `${from} to ${to}`
    }

    const whoSlug = who ? `${slugify(who, { preserveCase: true })}` : ''
    const mediumSlug = slugify(<string>medium, { preserveCase: true })

    const summarySlug = slugify(<string>summary, { preserveCase: true, suggestedLength: 40 })
    const partialSlug = summarySlug ? `${whoSlug}_${summarySlug}` : whoSlug
    const fileName = messageFileName(when, mediumSlug, partialSlug)

    const ddfw = new DayDirFileWriter(date, config.DIR_TIME)
    const entryWhen = when.time

    const attachments = attachmentFiles.length > 0 ? attachmentFiles.map((f) => ({ file: f })) : undefined
    const message = new MessageDocument({
      from,
      to,
      when,
      medium,
      summary,
      attachments,
      ...(audioRel ? { rel: audioRel } : {}),
    })
    let data = message.toMarkdown()
    if (body) {
      data += '\n' + body
    }

    if (rawArgs.category === undefined && rawArgs.c === undefined && isIMessage(medium)) {
      const categorize = notebookMessageDayCategorizer(config, context.secrets, {
        signal: context.signal,
        warn: (message) => output.log(message),
      })
      category = `${await categorize({ medium, from, to, summary, body: body ?? summary ?? '' })} Complete`
    }

    const filePath = await ddfw.write(fileName, data.trimStart())
    const fullPath = path.join(ddfw.fullDir, filePath)
    if (clipHashes) await recordFiledClips(config, path.relative(config.DIR_BASE, fullPath), clipHashes)

    const commEntry = `${who} ${medium}`.trim() // we trim in case there's no 'who'

    const dayItem = `${entryWhen} > ${commEntry} -> [${summary || ''}](${filePath})`
    await withDayWrite(config, date.ymd, () => writeDayItems(date, category, dayItem, { timeDir: config.DIR_TIME }))

    if (context.platform === CommandPlatform.Console) {
      await openEditor([{ file: fullPath, line: data.split('\n').length }])
    }

    if (runKey) await clearTranscriptRun(runKey)

    output.log(`\n  Successfully created ${filePath}.\n`)

    return CommandResult.success({ filePath: fullPath })
  }
}
