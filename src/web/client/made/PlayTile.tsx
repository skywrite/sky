import { type PlayerTrack, sameTrack } from './player.ts'
import { PlayGlyph } from './PlayGlyph.tsx'
import { usePlayer } from './usePlayer.ts'
import './PlayTile.css'

/** A podcast's tile: pressing it plays the episode, and pauses it while it plays. */
export function PlayTile({ track }: { track: PlayerTrack }) {
  const player = usePlayer()
  const on = player.playing && player.track !== null && sameTrack(player.track, track)
  return (
    <button
      type="button"
      className="sky-play-tile"
      data-on={on}
      onClick={() => player.toggle(track)}
      aria-label={`${on ? 'Pause' : 'Play'} ${track.title}`}
    >
      <PlayGlyph playing={on} />
    </button>
  )
}
