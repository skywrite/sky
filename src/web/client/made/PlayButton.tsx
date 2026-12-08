import { Button } from '@mantine/core'
import { type PlayerTrack, sameTrack } from './player.ts'
import { usePlayer } from './usePlayer.ts'

/** The first action on a podcast's details: Play, and Pause while it plays. */
export function PlayButton({ track }: { track: PlayerTrack }) {
  const player = usePlayer()
  const on = player.playing && player.track !== null && sameTrack(player.track, track)
  return (
    <Button variant="primary" size="sm" onClick={() => player.toggle(track)}>
      {on ? 'Pause' : 'Play'}
    </Button>
  )
}
