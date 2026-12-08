import type { CSSProperties } from 'react'
import { madeCallHref, madeHref } from './items.ts'
import { clock, partAt } from './player.ts'
import { PlayGlyph } from './PlayGlyph.tsx'
import { usePlayer } from './usePlayer.ts'
import { usePlayerClock } from './usePlayerClock.ts'
import './PlayerBar.css'

/**
 * What is playing, docked low over whatever page is open. It shows only while something is loaded:
 * play or pause, the episode and the part it is in, how far in it is, the speed, and a way to put it away.
 */
export function PlayerBar() {
  const player = usePlayer()
  const { time, duration } = usePlayerClock()
  const track = player.track
  if (!track) return null
  const length = duration || track.seconds || 0
  const at = Math.min(time, length || time)
  const part = track.parts[partAt(track.parts, at)]
  const where =
    track.href ?? (track.id ? madeHref(track.id) : track.calls[0] ? madeCallHref(track.calls[0]) : madeHref())
  const played = length > 0 ? `${Math.min(100, (at / length) * 100)}%` : '0%'
  return (
    <div className="sky-player" role="group" aria-label="Now playing">
      <button
        type="button"
        className="sky-player-play"
        onClick={() => player.toggle(track)}
        aria-label={player.playing ? 'Pause' : 'Play'}
      >
        <PlayGlyph playing={player.playing} />
      </button>
      <a className="sky-player-text" href={where} title={track.href ? 'Show where it is' : 'Show it in Sky Made'}>
        <span className="sky-player-title">{track.title}</span>
        <span
          className="sky-player-part"
          data-trouble={player.trouble !== ''}
          role={player.trouble ? 'alert' : undefined}
        >
          {player.trouble || part?.title || track.note || 'Podcast'}
        </span>
      </a>
      <input
        type="range"
        className="sky-player-track"
        min={0}
        max={Math.max(1, Math.floor(length))}
        step={1}
        value={Math.floor(at)}
        disabled={length === 0}
        onChange={(event) => player.scrub(Number(event.currentTarget.value))}
        aria-label="Position"
        aria-valuetext={`${clock(at)} of ${clock(length)}`}
        style={{ '--played': played } as CSSProperties}
      />
      <span className="sky-player-time">
        {clock(at)} of {clock(length)}
      </span>
      <button
        type="button"
        className="sky-player-speed"
        onClick={player.faster}
        aria-label={`Speed ${player.speed}×. Change the speed`}
      >
        {player.speed}×
      </button>
      <button type="button" className="sky-player-close" onClick={player.close} aria-label="Close the player">
        ×
      </button>
    </div>
  )
}
