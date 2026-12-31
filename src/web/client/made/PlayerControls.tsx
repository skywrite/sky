import { type CSSProperties, type ReactNode, useEffect, useState } from 'react'
import { clock, type PlayerTrack, sameTrack } from './player.ts'
import { PlayGlyph } from './PlayGlyph.tsx'
import { usePlayer } from './usePlayer.ts'
import { usePlayerClock } from './usePlayerClock.ts'

/** The reply and the dock control the same sound. Only the dock puts a title between Play and the timeline. */
export function PlayerControls({ track, children }: { track: PlayerTrack; children?: ReactNode }) {
  const player = usePlayer()
  const loaded = player.track !== null && sameTrack(player.track, track)
  const playing = loaded && player.playing
  // Picking a start on an idle episode should leave anything already playing alone until Play.
  const [start, setStart] = useState(0)
  useEffect(() => {
    // The episode can also start from a chapter or Sky Made.
    if (loaded) setStart(0)
  }, [loaded])
  const toggle = () => {
    if (!loaded && start > 0) player.playFrom(track, start)
    else player.toggle(track)
  }
  const action = playing ? 'Pause' : 'Play'
  return (
    <>
      <button
        type="button"
        className="sky-player-play"
        onClick={toggle}
        aria-label={children ? action : `${action} ${track.title}`}
      >
        <PlayGlyph playing={playing} />
      </button>
      {children}
      {loaded ? (
        <LoadedPosition track={track} />
      ) : (
        <Position time={start} length={track.seconds ?? 0} onSeek={setStart} />
      )}
      <button
        type="button"
        className="sky-player-speed"
        onClick={player.faster}
        aria-label={`Speed ${player.speed}×. Change the speed`}
      >
        {player.speed}×
      </button>
    </>
  )
}

/** Only the loaded episode follows the clock, however many players a chat shows. */
function LoadedPosition({ track }: { track: PlayerTrack }) {
  const { time, duration } = usePlayerClock()
  const { scrub } = usePlayer()
  return <Position time={time} length={duration || track.seconds || 0} onSeek={scrub} />
}

function Position({ time, length, onSeek }: { time: number; length: number; onSeek: (seconds: number) => void }) {
  const at = Math.min(time, length || time)
  const played = length > 0 ? `${(at / length) * 100}%` : '0%'
  const label = length > 0 ? `${clock(at)} of ${clock(length)}` : clock(at)
  return (
    <>
      <input
        type="range"
        className="sky-player-track"
        min={0}
        max={Math.max(1, Math.floor(length))}
        step={1}
        value={Math.floor(at)}
        disabled={length === 0}
        onChange={(event) => onSeek(Number(event.currentTarget.value))}
        aria-label="Position"
        aria-valuetext={label}
        style={{ '--played': played } as CSSProperties}
      />
      <span className="sky-player-time">{label}</span>
    </>
  )
}
