import * as path from 'node:path'
import { transcribeAudio } from '#commands/all/audio/transcript/lib/audio.ts'
import { glossaryKeywords, loadGlossary } from '#commands/all/audio/transcript/lib/glossary.ts'
import { Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'
import { DIR_DAY_ATTACHMENTS, DIR_PEOPLE, DIR_PEOPLE_OLD, DIR_STATE, DIR_TIME, FILE_ABOUT_ME } from '#config'
import {
  BEEPER_UNRESPONSIVE,
  BeeperClient,
  BeeperError,
  beeperNotice,
  createFirstContactPitchScreen,
  grantExpired,
  loadBeeperGrant,
  loadBeeperSyncState,
  notebookSenderNames,
  openClosedBeeper,
  restartStuckBeeper,
  syncBeeper,
  syncRestartingBeeper,
} from '#lib/beeper/mod.ts'
import type { BeeperNotice, BeeperSyncOptions, BeeperSyncResult } from '#lib/beeper/mod.ts'
import { openMacSenderLookup } from '#lib/macMessages/mod.ts'
import probeMedia from '#lib/media/ffmpeg/probeMedia.ts'
import { notebookMessageDayCategorizer } from '#lib/messageDayCategory.ts'
import { voiceNoteSummary } from '#lib/notebook/voiceNoteName.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import { AboutMeDocument } from '#shared/models/AboutMe/mod.ts'
import PeopleStore from '#shared/models/Store/PeopleStore/mod.ts'
import { fetchNow } from '#shared/nbfs/mod.ts'
import { Instant, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

const params = {
  days: Flag.number('How far back the first run reaches, in days', { default: 7 }),
  limit: Flag.number('Chats per run; the rest wait for the next run', { default: 100 }),
  dryRun: Flag.bool('Show what would be saved without writing', { short: 'n', default: false }),
}

type Params = InferParams<typeof params>

/**
 * The sync's outcome; `unavailable` names why nothing could run, which is not an error.
 * `connected` is false when Beeper was never connected, so nothing is expected to save.
 */
export type BeeperSyncOutcome = BeeperSyncResult | { unavailable: string; connected: boolean }

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'beeper:inbox:sync': { params: Params; result: BeeperSyncOutcome }
  }
}

export const BEEPER_SYNC_STATE = path.join(DIR_STATE, 'beeper', 'sync.json')

/**
 * What the sidebar says about Beeper after a heartbeat run, or null: a sync
 * that has not finished for two hours, with the latest reason, or a chat left
 * unanswered that long. Nothing when Beeper was never connected.
 */
export async function beeperSyncNotice(
  run: CommandResult<BeeperSyncOutcome>,
  nowMs: number,
): Promise<BeeperNotice | null> {
  const outcome = run.status === 'success' ? run.data : undefined
  if (outcome && !('unavailable' in outcome)) return beeperNotice({ nowMs, stuck: outcome.stuck })
  if (outcome && !outcome.connected) return null
  const failure = outcome?.unavailable ?? run.message ?? 'The Beeper sync failed.'
  const state = await loadBeeperSyncState(BEEPER_SYNC_STATE).catch(() => null)
  return beeperNotice({ nowMs, failure, ...(state?.lastRun ? { lastFinished: state.lastRun.at } : {}) })
}

/** The notebook owner's name, written for the owner on every network; nothing when about-me has none. */
async function ownerName(): Promise<string | undefined> {
  try {
    return AboutMeDocument.fromMarkdown(await readTextFile(FILE_ABOUT_ME)).fullName || undefined
  } catch {
    return undefined
  }
}

export default class BeeperInboxSyncTask extends Command {
  static override description: CommandDescription = {
    name: 'beeper:inbox:sync',
    description: 'Save new Beeper messages into the day’s messages folder.',
    descriptionLong: [
      'Asks Beeper Desktop which chats in the primary inbox moved since the',
      'last run and saves their new messages, one file per chat per day, in',
      'the shape Slack and Gmail captures use. Your own messages are saved too,',
      'so Outbox can tell when you answered. Only networks switched on under',
      'Settings → Connections → Beeper are saved; a network seen for the first',
      'time waits, off, and groups stay out until chosen. Muted, archived,',
      'low-priority and read-only chats stay out; Slack accounts stay out',
      'because agent-slack already captures them. iMessage senders, whom Beeper',
      'shows by number alone, are named from this Mac’s Contacts and Messages',
      'when the service may read them (Settings → Connections → Messages on this Mac).',
      'A sender whose number or address a people record carries (`phone:`, `email:`)',
      'is filed under that record’s name on every network, whatever the phone calls them.',
      'A voice note is transcribed with the provider chosen under Settings → AI →',
      'Speech & audio → File transcription when Beeper offers no words, so the file carries them.',
      'When Beeper Desktop is closed, Sky opens it in the background (at most every 10 minutes) and tries again.',
      'When it is open but stops answering, Sky restarts it and tries again: never while it is the app',
      'in front, at most once an hour, and after a restart that did not help, not for a day.',
      'Neither happens while the Mac sleeps or within a minute of typing or clicking, and a dry run does neither.',
      'A chat Beeper leaves unanswered is skipped so the others still save, and asked for again every hour.',
      'Designed to run on the heartbeat. Idempotent and non-interactive.',
    ],
    usage: ['sky beeper:inbox:sync', 'sky beeper:inbox:sync --days 7', 'sky beeper:inbox:sync --dry-run'],
    params,
  }

  async run({ args, context }: CommandArgs<Params>): Promise<CommandResult<BeeperSyncOutcome>> {
    const { output, secrets } = context
    const grant = await loadBeeperGrant(secrets)
    const unavailable = (reason: string, connected = true) => {
      output.log(reason)
      return CommandResult.success<BeeperSyncOutcome>({ unavailable: reason, connected })
    }
    if (!grant) return unavailable('Beeper is not connected. Run: sky beeper:auth', false)
    if (grantExpired(grant))
      return unavailable('Sky’s connection to Beeper expired. Reconnect Beeper in Settings, or run: sky beeper:auth')
    try {
      const people = await PeopleStore.build([DIR_PEOPLE, DIR_PEOPLE_OLD]).catch(() => null)
      const options: Omit<BeeperSyncOptions, 'now'> = {
        client: new BeeperClient(grant.token),
        timeDir: DIR_TIME,
        attachmentsDir: DIR_DAY_ATTACHMENTS,
        stateFile: BEEPER_SYNC_STATE,
        stateDir: DIR_STATE,
        timezone: (await fetchNow()).timezone,
        backfillDays: args.days,
        chatLimit: args.limit,
        names: notebookSenderNames(people, await openMacSenderLookup()),
        screenFirstContactPitch: createFirstContactPitchScreen({
          model: decisionModel('default', { secrets }),
          signal: context.signal,
        }),
        categorizeIMessage: notebookMessageDayCategorizer({ DIR_PEOPLE, DIR_PEOPLE_OLD, FILE_ABOUT_ME }, secrets, {
          people,
          signal: context.signal,
          warn: (message) => output.log(message),
        }),
        ownerName: await ownerName(),
        transcribe: async (audio, fileName) => {
          const glossary = await loadGlossary()
          const heard = await transcribeAudio(audio, fileName, {
            keywords: glossary ? glossaryKeywords(glossary) : [],
            signal: context.signal,
          })
          return heard.text
        },
        duration: async (file) => (await probeMedia(file)).durationSeconds,
        voiceNoteName: (transcript) => voiceNoteSummary(transcript, { signal: context.signal }),
        dryRun: args.dryRun,
        log: (line: string) => output.log(line),
      }
      const sync = (afterRestart: boolean) =>
        syncBeeper({
          ...options,
          afterRestart,
          now: Instant.fromEpochMilliseconds(new ZonedDateTime().epochMilliseconds).toString(),
        })
      const result = args.dryRun
        ? await sync(false)
        : await syncRestartingBeeper(
            sync,
            async () => {
              output.log(`${BEEPER_UNRESPONSIVE} Restarting it…`)
              const state = await loadBeeperSyncState(BEEPER_SYNC_STATE)
              return restartStuckBeeper({ stateDir: DIR_STATE, lastFinished: state.lastRun?.at })
            },
            () => openClosedBeeper({ stateDir: DIR_STATE }),
          )
      if (result.accountsSkipped.length) output.log(`Left to agent-slack: ${result.accountsSkipped.join(', ')}`)
      if (result.accountsOff.length) output.log(`Switched off in Settings: ${result.accountsOff.join(', ')}`)
      for (const held of result.held) output.log(`Held for a look: ${held.chat} (${held.network})`)
      for (const skipped of result.skipped) output.log(`Skipped ${skipped.chat}: ${skipped.reason}`)
      for (const note of result.notes) output.log(note)
      output.log(
        `${result.messages} message(s) in ${result.chats} chat(s)${result.files.length ? `, ${result.files.length} file(s)` : ''}${result.complete ? '' : ' — more chats wait for the next run'}${args.dryRun ? ' (dry run)' : ''}.`,
      )
      return CommandResult.success(result)
    } catch (error) {
      if (error instanceof BeeperError && error.kind === 'unavailable') return unavailable(error.message)
      if (error instanceof BeeperError) return CommandResult.fail(error.message)
      throw error
    }
  }
}
