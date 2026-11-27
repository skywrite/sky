/**
 * current_time: the time now, for the voice backend. Spoken turns carry no time stamps and the call's
 * prompts hold only the time it started, so without this Sol could not answer "what time is it?" or
 * judge "in an hour" late in a call. It reads both clocks fresh on every call.
 */
import type { FunctionTool } from 'openai/resources/live/live'
import { spokenDate, spokenTime } from '#commands/lib/voice/page.ts'
import { fetchNowSync } from '#shared/nbfs/mod.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { VoiceTool } from './mod.ts'

export const CURRENT_TIME_TOOL = 'current_time'

export interface ClockToolOptions {
  timeDir: string
  /** The computer's clock; tests pass a fixed one */
  now?: () => ZonedDateTime
  /** The notebook's clock for a given system time; throws when no day has been started */
  notebookNow?: (system: ZonedDateTime) => ZonedDateTime
}

const DEFINITION: FunctionTool = {
  type: 'function',
  name: CURRENT_TIME_TOOL,
  description:
    "The time now: the computer's date, time and zone, and the notebook's day. Spoken turns carry no time stamps and the call's context holds only when it started, so use this for anything that depends on the time now.",
  parameters: { type: 'object', properties: {} },
  strict: false,
}

export function currentTimeTool(options: ClockToolOptions): VoiceTool {
  const systemNow = options.now ?? (() => new ZonedDateTime())
  const notebookNow = options.notebookNow ?? ((now) => fetchNowSync({ timeDir: options.timeDir, now }))
  return {
    definition: DEFINITION,
    run: async () => {
      const system = systemNow()
      const now = `It is ${spokenDate(system.plainDateTime.plainDate)}, ${spokenTime(system.time)} (${system.timezone}).`
      let notebook: ZonedDateTime
      try {
        notebook = notebookNow(system)
      } catch {
        return `${now} No notebook day has been started.`
      }
      // The notebook keeps a day open past midnight until the next one starts (its time runs on, like 25:30).
      if (notebook.date === system.date) return `${now} The notebook's day is today.`
      return `${now} The notebook's day is still ${spokenDate(notebook.plainDateTime.plainDate)}: no new day has been started yet.`
    },
  }
}
