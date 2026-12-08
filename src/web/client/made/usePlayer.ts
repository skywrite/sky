import { useContext } from 'react'
import { type Player, PlayerContext } from './player.ts'

/** The app's one player: what is loaded, whether it plays, and its controls. */
export function usePlayer(): Player {
  return useContext(PlayerContext)
}
