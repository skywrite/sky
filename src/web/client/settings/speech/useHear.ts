import { useCallback, useEffect, useRef, useState } from 'react'
import { playVoicePreview } from '../../voice/voicePreview.ts'

export function useHear() {
  const [playing, setPlaying] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const callRef = useRef<ReturnType<typeof playVoicePreview> | null>(null)
  const stop = useCallback(() => {
    callRef.current?.stop()
    callRef.current = null
    setPlaying(null)
  }, [])
  const hear = useCallback(
    (voice: string) => {
      stop()
      setError(null)
      const audio = audioRef.current
      if (!audio) return
      setPlaying(voice)
      try {
        callRef.current = playVoicePreview({
          voice,
          audio,
          onError: (message) => setError(`Couldn’t play the ${voice} sample. ${message}`),
          onEnd: () => {
            callRef.current = null
            setPlaying(null)
          },
        })
      } catch {
        setPlaying(null)
        setError(
          `Couldn’t start the ${voice} sample. Open Sky over HTTPS or localhost in a browser that supports voice calls.`,
        )
      }
    },
    [stop],
  )
  useEffect(() => stop, [stop])
  return { playing, error, audioRef, hear, stop }
}
