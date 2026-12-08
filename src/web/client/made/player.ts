import { createContext } from 'react'
import { callFileHref, fileHref, type MadeItem, type MadePart } from './items.ts'

/** Something the player plays: a podcast Sky made, or a voice note in a saved conversation. */
export interface PlayerTrack {
  title: string
  /** A line under the title while no part is playing; a podcast is called one unless this says otherwise */
  note?: string
  /** The page it belongs to; a made thing is found in Sky Made without this */
  href?: string
  /** Where its sound is served from */
  src: string
  /** Its length as Sky recorded it, shown until the sound itself says */
  seconds: number | null
  parts: MadePart[]
  /** The made thing's id, when the list has told of it */
  id?: string
  /** The tool calls that made it: a chat's run knows the episode only by its call */
  calls: string[]
}

/** The player's standing and its controls. What changes many times a second is kept apart, in `PlayerClock`. */
export interface Player {
  /** What is loaded, playing or paused; null when the player is closed */
  track: PlayerTrack | null
  playing: boolean
  speed: number
  /** Why the sound will not play, in a sentence; empty while all is well */
  trouble: string
  /** Play this from the start, or pause and carry on when it is what is loaded */
  toggle: (track: PlayerTrack) => void
  /** Play this from a given second */
  playFrom: (track: PlayerTrack, seconds: number) => void
  /** Move within what is loaded, playing or not */
  scrub: (seconds: number) => void
  /** Step to the next speed, and round again to normal */
  faster: () => void
  /** Stop and put the player away */
  close: () => void
}

export interface PlayerClock {
  /** Seconds played */
  time: number
  /** The sound's own length, 0 until it is known */
  duration: number
}

const idle = () => {}

export const PlayerContext = createContext<Player>({
  track: null,
  playing: false,
  speed: 1,
  trouble: '',
  toggle: idle,
  playFrom: idle,
  scrub: idle,
  faster: idle,
  close: idle,
})

export const PlayerClockContext = createContext<PlayerClock>({ time: 0, duration: 0 })

export const SPEEDS = [1, 1.25, 1.5, 2]

export function nextSpeed(speed: number): number {
  return SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length] ?? 1
}

/**
 * Whether two tracks are the same episode. The list knows an episode by its id and a chat's run by
 * the call that recorded it, so either is enough.
 */
export function sameTrack(a: PlayerTrack, b: PlayerTrack): boolean {
  return (a.id !== undefined && a.id === b.id) || a.calls.some((call) => b.calls.includes(call))
}

/** A made podcast as something to play; null for any other kind, or once its file is gone. */
export function trackOf(item: MadeItem): PlayerTrack | null {
  if (item.kind !== 'podcast' || item.shown.length === 0) return null
  return {
    id: item.id,
    title: item.title,
    src: fileHref(item.id, item.shown[0]),
    seconds: item.seconds,
    parts: item.parts,
    calls: item.calls,
  }
}

const fields = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}

/** The episode a finished recording run made, from the run's own result: a chat plays it in place. */
export function trackOfRun(run: {
  tool: string
  status: string | null
  callId?: string
  output?: unknown
}): PlayerTrack | null {
  const output = fields(run.output)
  if (run.tool !== 'ai_podcast' || run.status !== 'success' || !run.callId) return null
  if (typeof output.path !== 'string' || typeof output.title !== 'string') return null
  const parts = Array.isArray(output.parts)
    ? output.parts
        .map(fields)
        .flatMap((part) =>
          typeof part.title === 'string' && typeof part.start === 'number'
            ? [{ title: part.title, start: part.start }]
            : [],
        )
    : []
  return {
    title: output.title,
    src: callFileHref(run.callId),
    seconds: typeof output.seconds === 'number' ? output.seconds : null,
    parts: parts.length > 1 ? parts : [],
    calls: [run.callId],
  }
}

/** The part playing at a given second: the last one that has started; -1 when there are no parts. */
export function partAt(parts: MadePart[], seconds: number): number {
  let now = -1
  for (const [index, part] of parts.entries()) if (part.start <= seconds + 0.05) now = index
  return now
}

/** A moment or a length as a player shows it: `0:07`, `9:02`, `1:02:03`. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const rest = String(whole % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}

/** How long something plays, at a glance, in the list's own words: "45 s", "9 min". */
export function playLength(seconds: number): string {
  return seconds < 59.5 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.round(seconds / 60)} min`
}
