import { useContext } from 'react'
import { type PlayerClock, PlayerClockContext } from './player.ts'

/** How far the player is into what it plays. It changes several times a second, so only what shows the time reads it. */
export function usePlayerClock(): PlayerClock {
  return useContext(PlayerClockContext)
}
