import { madeCallHref, madeHref } from './items.ts'
import { partAt } from './player.ts'
import { PlayerControls } from './PlayerControls.tsx'
import { usePlayer } from './usePlayer.ts'
import { usePlayerClock } from './usePlayerClock.ts'
import './PlayerBar.css'

/**
 * What is playing, docked low over whatever page is open. It shows only while something is loaded:
 * play or pause, the episode and the part it is in, how far in it is, the speed, and a way to put it away.
 */
export function PlayerBar() {
  const player = usePlayer()
  const { time } = usePlayerClock()
  const track = player.track
  if (!track) return null
  const part = track.parts[partAt(track.parts, time)]
  const where =
    track.href ?? (track.id ? madeHref(track.id) : track.calls[0] ? madeCallHref(track.calls[0]) : madeHref())
  return (
    <div className="sky-player" role="group" aria-label="Now playing">
      <PlayerControls track={track}>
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
      </PlayerControls>
      <button type="button" className="sky-player-close" onClick={player.close} aria-label="Close the player">
        ×
      </button>
    </div>
  )
}
