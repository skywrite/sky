import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { clearTranscriptRun } from '#commands/all/audio/transcript/lib/transcriptRun.ts'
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
import { DayDirFileWriter, writeDayItems } from '#lib/nbfs/mod.ts'
import { copyFileDedup } from '#lib/notebook/attachments.ts'
import { withLock } from '#lib/outbox/files.ts'
import { openEditor } from '#lib/shell/openEditor.ts'
import slugify from '#lib/string/slugify.ts'
import type { Attachment } from '#shared/models/Markdown/Document/attachment.ts'
import MomentDocument from '#shared/models/Moment/mod.ts'
import TagSet from '#shared/models/TagSet/mod.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import { actionKindRel, dayDir } from '#shared/nbfs/mod.ts'
import { PlainDateTime, type When } from '#universal/dates/nbdt/mod.ts'
import { enrichMomentTags, type MomentTagMediaItem } from './lib/enrichTags.ts'
import { type MomentMediaDeps, prepareMomentMedia } from './lib/fromMedia.ts'

const params = {
  summary: ArgOrFlag.string('Moment title or short description (optional with --from-media or --from-voice-memo)', {
    short: 's',
    optional: true,
  }),
  fromMedia: Flag.string('Path(s) to photo(s) or video clip(s), comma-separated', { optional: true }),
  fromAudio: Flag.string('Path to a voice memo about the moment, or omit path to search Desktop', {
    long: 'from-voice-memo',
    short: 'a',
    optional: true,
  }),
  when: whenNBTime(),
  who: Flag.string('People who were there, comma-separated', { optional: true }),
  where: Flag.string('Place reference or name', { optional: true }),
  body: Flag.string('Optional story or notes about the moment', { optional: true }),
  tags: Flag.string('Tags separated by semicolons', { optional: true }),
  category: categoryComplete({ defaultCategory: 'Personal' }),
  noAutoTag: Flag.bool('Skip automatic tag enrichment from your notebook tag vocabulary', { default: false }),
  fresh: Flag.bool('Start over: forget what an earlier run of the recording already produced', { default: false }),
}

type Params = InferParams<typeof params>
type Result = { file: string; summary: string }

function parseCommaList(value: string | undefined): string[] {
  if (!value) return []
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

const RESERVED_MOMENT_SLUGS = new Set(['new', '_api'])

/**
 * Allocate a collision-free Moment slug within the day's `actions/moments/` folder, checking
 * existing `.md` files and `moments/<slug>/` attachment folders case-insensitively so Linux and
 * macOS APFS stay consistent. Moments live inside `time/<week>/<day>/actions/moments/`, so the
 * directory path carries the date and filenames stay readable `<Slug>.md` (matching day notes).
 */
async function allocateMomentSlug(
  timeDir: string,
  attachmentsRoot: string,
  whenDate: PlainDateTime['plainDate'],
  title: string,
): Promise<string> {
  const raw = slugify(title, { suggestedLength: 50, preserveCase: true }) || 'Moment'
  const base = RESERVED_MOMENT_SLUGS.has(raw.toLowerCase()) ? `${raw}-Moment` : raw
  const momentsDir = path.join(timeDir, dayDir(whenDate), actionKindRel('moment'))
  const dayAttachMomentsDir = path.join(attachmentsRoot, dayAttachmentsDir(whenDate), 'moments')
  const taken = new Set<string>()
  for (const dir of [momentsDir, dayAttachMomentsDir]) {
    const entries = await readdir(dir).catch(() => [] as string[])
    for (const entry of entries) {
      taken.add(entry.replace(/\.md$/i, '').toLowerCase())
    }
  }
  if (!taken.has(base.toLowerCase()) && !existsSync(path.join(momentsDir, `${base}.md`))) return base
  for (let suffix = 2; ; suffix++) {
    const candidate = `${base}-${suffix}`
    if (!taken.has(candidate.toLowerCase()) && !existsSync(path.join(momentsDir, `${candidate}.md`))) {
      return candidate
    }
  }
}

function escapeDayLinkTitle(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/([[\]\\])/g, '\\$1')
    .trim()
}

export default class MomentNewTask extends Command {
  static override description: CommandDescription = {
    name: 'moment:new',
    description: 'Create a new personal Moment.',
    params,
  }

  async run(input: CommandArgs<Params>, mediaDeps?: MomentMediaDeps): Promise<CommandResult<Result>> {
    const { args, context, tasks, rawArgs } = input
    const { output, config } = context
    let { summary, when, category, fromAudio, fromMedia } = args
    let body = args.body?.trim() || undefined
    let rel: string[] | undefined
    let who: string | string[] | undefined = args.who?.trim() || undefined
    let where = args.where?.trim() || undefined
    let tags = args.tags ? TagSet.fromString(args.tags).toString() || undefined : undefined
    let attachments: Attachment[] | undefined
    let whenRange: When | undefined
    let endWhen: PlainDateTime | undefined
    let tagMediaItems: MomentTagMediaItem[] | undefined
    let preallocatedSlug: string | undefined
    let runKey: string | null = null

    const useAudioPipeline = fromAudio !== undefined
    const useMediaPipeline = fromMedia !== undefined || (mediaDeps?.mediaPaths?.length ?? 0) > 0

    if (useAudioPipeline && useMediaPipeline) {
      return CommandResult.fail('Use --from-media or --from-voice-memo, not both.')
    }

    if (useAudioPipeline) {
      const summaryResult = await tasks.run('audio:transcript:summary', {
        fromAudio,
        fresh: args.fresh,
        when: rawArgs.when !== undefined ? args.when.toString() : undefined,
      })
      if (!summaryResult.ok || !summaryResult.data) {
        return CommandResult.fail(`Audio pipeline failed: ${summaryResult.message}`)
      }

      const data = summaryResult.data
      runKey = data.run

      if (!summary) summary = data.title
      if (!body) body = data.body
      if (data.rel.length > 0) rel = data.rel
      if (!who && data.who.length > 0) who = data.who
      if (data.time) when = new PlainDateTime(data.time)
    }

    if (useMediaPipeline) {
      const mediaPaths =
        mediaDeps?.mediaPaths && mediaDeps.mediaPaths.length > 0 ? [...mediaDeps.mediaPaths] : parseCommaList(fromMedia)
      if (mediaPaths.length === 0) {
        return CommandResult.fail('Provide at least one photo or video path with --from-media.')
      }
      for (const filePath of mediaPaths) {
        const info = await stat(filePath).catch(() => null)
        if (!info?.isFile()) return CommandResult.fail(`File not found: ${filePath}`)
      }

      const prepared = await prepareMomentMedia({
        mediaPaths,
        summary,
        where,
        when,
        whenWasStated: rawArgs.when !== undefined,
        includeTagStep: !args.noAutoTag,
        output,
        signal: context.signal,
        deps: mediaDeps,
      })

      if (context.signal?.aborted) return CommandResult.fail('Cancelled.')

      summary = prepared.summary
      when = prepared.when
      endWhen = prepared.endWhen
      whenRange = prepared.whenRange
      where = prepared.where ?? where
      tagMediaItems = prepared.items.map((item) => ({
        sceneSummary: item.sceneSummary,
        caption: item.caption,
        ...(item.locationRef ? { rel: [item.locationRef] } : {}),
      }))

      if (!args.noAutoTag && !context.signal?.aborted) {
        output.stage('tags', 'Adding tags')
        const enricher =
          mediaDeps?.enrichTags ?? ((enrichInput) => enrichMomentTags(enrichInput, { tagMenu: mediaDeps?.tagMenu }))
        const autoTags = await enricher({
          summary,
          when,
          endWhen,
          where,
          who,
          body,
          items: tagMediaItems,
        }).catch(() => undefined)
        if (autoTags) {
          tags = TagSet.fromArray([...TagSet.fromString(tags ?? ''), ...TagSet.fromString(autoTags)]).toString() || tags
        }
      }

      if (context.signal?.aborted) return CommandResult.fail('Cancelled.')

      output.stage('save', 'Saving the moment')

      const momentsLockDir = path.join(config.DIR_TIME, dayDir(when.plainDate), actionKindRel('moment'))
      await mkdir(momentsLockDir, { recursive: true })
      const momentSlug = await withLock(path.join(momentsLockDir, '.moment-slug.lock'), async () => {
        const chosen = await allocateMomentSlug(config.DIR_TIME, config.DIR_DAY_ATTACHMENTS, when.plainDate, summary!)
        const chosenAttachDir = path.join(
          config.DIR_DAY_ATTACHMENTS,
          dayAttachmentsDir(when.plainDate),
          `moments/${chosen}`,
        )
        // Reserve the attachment folder while holding the slug lock so concurrent drops never share a folder.
        await mkdir(chosenAttachDir, { recursive: true })
        return chosen
      })
      preallocatedSlug = momentSlug
      const momentPrefix = `moments/${momentSlug}`
      const attachDir = path.join(config.DIR_DAY_ATTACHMENTS, dayAttachmentsDir(when.plainDate), momentPrefix)
      const filedAttachments: Attachment[] = []

      try {
        for (const item of prepared.items) {
          if (context.signal?.aborted) {
            await rm(attachDir, { recursive: true, force: true }).catch(() => {})
            return CommandResult.fail('Cancelled.')
          }
          const stored = await copyFileDedup(item.filePath, attachDir, item.desiredName)
          if (!stored) {
            await rm(attachDir, { recursive: true, force: true }).catch(() => {})
            return CommandResult.fail(`Could not copy attachment: ${item.filePath}`)
          }
          filedAttachments.push({
            file: `${momentPrefix}/${stored}`,
            ...(item.locationRef ? { rel: [item.locationRef] } : {}),
            ...(item.caption ? { caption: item.caption } : {}),
          })
        }
      } catch (err) {
        await rm(attachDir, { recursive: true, force: true }).catch(() => {})
        throw err
      }

      attachments = filedAttachments
    }

    if (!summary?.trim()) {
      return CommandResult.fail('Missing required argument: summary (or use --from-media / --from-voice-memo)')
    }
    summary = summary.trim().replace(/[\r\n]+/g, ' ')

    if (useAudioPipeline && !args.noAutoTag && !context.signal?.aborted) {
      const enricher =
        mediaDeps?.enrichTags ?? ((enrichInput) => enrichMomentTags(enrichInput, { tagMenu: mediaDeps?.tagMenu }))
      const autoTags = await enricher({ summary, when, where, who, body }).catch(() => undefined)
      if (autoTags) {
        tags = TagSet.fromArray([...TagSet.fromString(tags ?? ''), ...TagSet.fromString(autoTags)]).toString() || tags
      }
    }

    const whenDate = when.plainDate
    const entryWhen = when.time
    const slug =
      preallocatedSlug ?? (await allocateMomentSlug(config.DIR_TIME, config.DIR_DAY_ATTACHMENTS, whenDate, summary))
    const momentFileName = `${actionKindRel('moment')}/${slug}.md`

    const ddfw = new DayDirFileWriter(whenDate, config.DIR_TIME)
    const whoVal = Array.isArray(who) && who.length > 4 ? who : Array.isArray(who) ? who.join(', ') : who
    const relVal: string | string[] | undefined = rel && rel.length > 4 ? rel : rel ? rel.join(', ') : undefined
    const moment = MomentDocument.create({
      summary,
      when: whenRange ?? when,
      where,
      who: whoVal,
      rel: relVal,
      tags,
      attachments,
      body,
    })

    const data = moment.toMarkdown()

    let file: string
    try {
      file = await ddfw.write(momentFileName, data)
    } catch (err) {
      if (preallocatedSlug) {
        const attachDir = path.join(
          config.DIR_DAY_ATTACHMENTS,
          dayAttachmentsDir(whenDate),
          `moments/${preallocatedSlug}`,
        )
        await rm(attachDir, { recursive: true, force: true }).catch(() => {})
      }
      return CommandResult.error(err as Error, 'Failed to write moment file')
    }

    try {
      const dayItem = `${entryWhen} > Moment -> [${escapeDayLinkTitle(summary)}](${file})`
      const dayLock = path.join(ddfw.fullDir, '.day-write.lock')
      await withLock(dayLock, () => writeDayItems(whenDate, category, dayItem, { timeDir: config.DIR_TIME }))
    } catch (err) {
      return CommandResult.error(err as Error, 'Failed to write day item')
    }

    if (context.platform === CommandPlatform.Console) {
      openEditor([{ file: path.join(ddfw.fullDir, file), line: data.split('\n').length }])
      await delay(500)
    }

    if (runKey) await clearTranscriptRun(runKey)

    output.log(`\n  Successfully created moment ${file}.\n`)

    return CommandResult.success({ file: path.join(ddfw.fullDir, file), summary })
  }
}
