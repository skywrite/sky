import { clock, partAt, type PlayerTrack, sameTrack } from './player.ts'
import { usePlayer } from './usePlayer.ts'
import { usePlayerClock } from './usePlayerClock.ts'

/** What a podcast covers, part by part. Pressing a part plays from where it starts; the part playing is marked. */
export function MadeParts({ track }: { track: PlayerTrack }) {
  const player = usePlayer()
  const { time } = usePlayerClock()
  const loaded = player.track !== null && sameTrack(player.track, track)
  const now = loaded ? partAt(track.parts, time) : -1
  return (
    <ol className="sky-made-parts" aria-label="What it covers">
      {track.parts.map((part, index) => (
        <li key={`${part.start} ${part.title}`}>
          <button
            type="button"
            data-now={index === now}
            aria-current={index === now ? 'true' : undefined}
            onClick={() => player.playFrom(track, part.start)}
          >
            <time>{clock(part.start)}</time>
            <span>{part.title}</span>
          </button>
        </li>
      ))}
    </ol>
  )
}
