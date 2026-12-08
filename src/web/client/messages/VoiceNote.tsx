import { clock, type PlayerTrack, sameTrack } from '../made/player.ts'
import { PlayGlyph } from '../made/PlayGlyph.tsx'
import { usePlayer } from '../made/usePlayer.ts'
import { usePlayerClock } from '../made/usePlayerClock.ts'
import './VoiceNote.css'

/** `1:10` or `1:02:03` as seconds; null for anything else. */
export function secondsOf(length: string | null): number | null {
  if (!length || !/^\d+(?::\d{1,2}){1,2}$/.test(length)) return null
  return length.split(':').reduce((total, part) => total * 60 + Number(part), 0)
}

/** How far in, shown only on the note that is loaded: it changes several times a second. */
function Elapsed({ seconds }: { seconds: number | null }) {
  const { time, duration } = usePlayerClock()
  const whole = duration || seconds || 0
  return (
    <span className="sky-voice-time">
      Voice note, {whole > 0 ? `${clock(Math.min(time, whole))} of ${clock(whole)}` : clock(time)}
    </span>
  )
}

/**
 * A voice note where it was sent: a button that plays it through the app's
 * one player, so it carries on while the page is read, at the person's own
 * speed, and stops whatever else was playing.
 */
export function VoiceNote({
  track,
  length,
  original,
}: {
  track: PlayerTrack
  /** Its length as the file wrote it, shown until it plays */
  length: string | null
  /** The recording as it was saved, offered when it will not play */
  original: string
}) {
  const player = usePlayer()
  const loaded = player.track !== null && sameTrack(player.track, track)
  const on = loaded && player.playing
  return (
    <div className="sky-voice">
      <button
        type="button"
        className="sky-voice-play"
        data-on={on}
        onClick={() => player.toggle(track)}
        aria-label={on ? 'Pause voice note' : 'Play voice note'}
      >
        <PlayGlyph playing={on} />
      </button>
      {loaded ? <Elapsed seconds={track.seconds} /> : <span>Voice note{length ? `, ${length}` : ''}</span>}
      {loaded && player.trouble && (
        <span className="sky-voice-trouble" role="alert">
          {player.trouble}{' '}
          <a href={original} target="_blank" rel="noreferrer">
            Open the file
          </a>
        </span>
      )}
    </div>
  )
}
