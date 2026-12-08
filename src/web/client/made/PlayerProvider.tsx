import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import {
  nextSpeed,
  type Player,
  type PlayerClock,
  PlayerClockContext,
  PlayerContext,
  type PlayerTrack,
  sameTrack,
} from './player.ts'

const WILL_NOT_PLAY = 'Sky could not play this. Its file may have been moved or deleted.'
const NOT_STARTED = 'The browser did not let this start. Press Play again.'

/** The sound has told its length: a jump can be made within it. */
const HAS_LENGTH = 1

/**
 * The app's one player. It sits above the pages, so what is playing carries on while the person
 * moves between Sky Made, a chat and anything else; a row, a chat's run and the docked bar all work
 * the same sound through `usePlayer`.
 */
export function PlayerProvider({ children }: { children: ReactNode }) {
  const audio = useRef<HTMLAudioElement>(null)
  const [track, setTrack] = useState<PlayerTrack | null>(null)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [trouble, setTrouble] = useState('')
  const [clock, setClock] = useState<PlayerClock>({ time: 0, duration: 0 })
  // What the controls act on, read where a render's own values would be stale.
  const loaded = useRef<PlayerTrack | null>(null)
  const rate = useRef(1)
  // A second to start from, held until the sound has loaded far enough to jump.
  const startAt = useRef(0)

  const play = useCallback(() => {
    audio.current?.play().catch((problem: Error) => {
      // A pause or another track cutting in is no trouble; anything else is said.
      if (problem.name === 'AbortError') return
      setTrouble(problem.name === 'NotAllowedError' ? NOT_STARTED : WILL_NOT_PLAY)
    })
  }, [])

  const playFrom = useCallback(
    (next: PlayerTrack, seconds: number) => {
      const element = audio.current
      if (!element) return
      setTrouble('')
      if (loaded.current && sameTrack(loaded.current, next) && !element.error) {
        if (element.readyState >= HAS_LENGTH) element.currentTime = seconds
        else startAt.current = seconds
      } else {
        loaded.current = next
        startAt.current = seconds
        setTrack(next)
        setClock({ time: seconds, duration: 0 })
        element.src = next.src
        // A new sound starts at the browser's default speed unless told the person's own.
        element.defaultPlaybackRate = rate.current
        element.playbackRate = rate.current
      }
      play()
    },
    [play],
  )

  const toggle = useCallback(
    (next: PlayerTrack) => {
      const element = audio.current
      if (!element) return
      if (!loaded.current || !sameTrack(loaded.current, next) || element.error) return playFrom(next, 0)
      setTrouble('')
      if (element.paused) play()
      else element.pause()
    },
    [play, playFrom],
  )

  const scrub = useCallback((seconds: number) => {
    const element = audio.current
    if (!element || !loaded.current) return
    if (element.readyState >= HAS_LENGTH) element.currentTime = seconds
    else startAt.current = seconds
    setClock((now) => ({ ...now, time: seconds }))
  }, [])

  const faster = useCallback(() => {
    rate.current = nextSpeed(rate.current)
    setSpeed(rate.current)
    if (!audio.current) return
    audio.current.defaultPlaybackRate = rate.current
    audio.current.playbackRate = rate.current
  }, [])

  const close = useCallback(() => {
    const element = audio.current
    loaded.current = null
    startAt.current = 0
    if (element) {
      element.pause()
      element.removeAttribute('src')
      element.load()
    }
    setTrack(null)
    setPlaying(false)
    setTrouble('')
    setClock({ time: 0, duration: 0 })
  }, [])

  const player = useMemo<Player>(
    () => ({ track, playing, speed, trouble, toggle, playFrom, scrub, faster, close }),
    [track, playing, speed, trouble, toggle, playFrom, scrub, faster, close],
  )

  const tell = () => {
    const element = audio.current
    if (!element || !loaded.current) return
    setClock({ time: element.currentTime, duration: Number.isFinite(element.duration) ? element.duration : 0 })
  }

  return (
    <PlayerContext.Provider value={player}>
      <PlayerClockContext.Provider value={clock}>
        {children}
        <audio
          ref={audio}
          className="sky-player-sound"
          preload="metadata"
          onLoadedMetadata={(event) => {
            if (startAt.current > 0) event.currentTarget.currentTime = startAt.current
            startAt.current = 0
            tell()
          }}
          onDurationChange={tell}
          onTimeUpdate={tell}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => {
            // Putting the player away empties the sound, which is no failure.
            if (!loaded.current) return
            setPlaying(false)
            setTrouble(WILL_NOT_PLAY)
          }}
        />
      </PlayerClockContext.Provider>
    </PlayerContext.Provider>
  )
}
