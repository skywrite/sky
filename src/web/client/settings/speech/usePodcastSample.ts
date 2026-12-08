import { useCallback, useEffect, useRef, useState } from 'react'
import type { PodcastVoice } from '#universal/ai/podcastVoices.ts'

export type SamplePhase = 'idle' | 'loading' | 'playing'

export const voiceSampleId = (voice: string) => `voice:${voice}`
export const pairSampleId = (hostA: string, hostB: string) => `pair:${hostA}:${hostB}`

/**
 * Plays single-voice and two-host WAV samples from `/settings/_api/podcast/sample`.
 * Caches fetched blob URLs for the life of the settings page so replays start immediately.
 */
export function usePodcastSample() {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [phase, setPhase] = useState<SamplePhase>('idle')
  const [error, setError] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const cacheRef = useRef<Map<string, string>>(new Map())
  const activeRef = useRef<string | null>(null)
  const requestSeqRef = useRef(0)

  const stop = useCallback(() => {
    requestSeqRef.current++
    abortRef.current?.abort()
    abortRef.current = null
    activeRef.current = null
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    setActiveId(null)
    setPhase('idle')
  }, [])

  const startPlayback = useCallback((id: string, url: string, label: string, seq: number) => {
    const audio = audioRef.current
    if (!audio || seq !== requestSeqRef.current) return
    activeRef.current = id
    setActiveId(id)
    setPhase('playing')
    audio.src = url
    void audio.play().catch((problem: unknown) => {
      if (seq !== requestSeqRef.current) return
      const name = problem instanceof Error ? problem.name : ''
      if (name === 'AbortError') return
      activeRef.current = null
      setActiveId(null)
      setPhase('idle')
      setError(
        name === 'NotAllowedError'
          ? 'The browser did not let the sample start. Press Play sample again.'
          : `Couldn’t play ${label}.`,
      )
    })
  }, [])

  const play = useCallback(
    (id: string, label: string, body: { voice: PodcastVoice } | { hostA: PodcastVoice; hostB: PodcastVoice }) => {
      if (activeRef.current === id) {
        stop()
        return
      }
      stop()
      setError(null)
      const seq = requestSeqRef.current
      const cached = cacheRef.current.get(id)
      if (cached) {
        startPlayback(id, cached, label, seq)
        return
      }
      const audio = audioRef.current
      if (!audio) return
      // Keep the audio element gesture-associated while the sample downloads on Safari.
      audio.load()
      const controller = new AbortController()
      abortRef.current = controller
      activeRef.current = id
      setActiveId(id)
      setPhase('loading')
      void (async () => {
        try {
          const response = await fetch('/settings/_api/podcast/sample', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: controller.signal,
          })
          if (seq !== requestSeqRef.current || controller.signal.aborted) return
          if (!response.ok) {
            const detail = (await response.json().catch(() => null)) as { message?: string } | null
            throw new Error(detail?.message ?? `The service answered ${response.status}.`)
          }
          const blob = await response.blob()
          if (seq !== requestSeqRef.current || controller.signal.aborted) return
          const url = URL.createObjectURL(blob)
          cacheRef.current.set(id, url)
          abortRef.current = null
          startPlayback(id, url, label, seq)
        } catch (problem: unknown) {
          if (seq !== requestSeqRef.current || controller.signal.aborted) return
          abortRef.current = null
          activeRef.current = null
          setActiveId(null)
          setPhase('idle')
          const message = problem instanceof Error ? problem.message : String(problem)
          setError(`Couldn’t play ${label}. ${message}`)
        }
      })()
    },
    [startPlayback, stop],
  )

  const playVoice = useCallback(
    (voice: PodcastVoice) => play(voiceSampleId(voice), `the ${voice} sample`, { voice }),
    [play],
  )

  const playPair = useCallback(
    (hostA: PodcastVoice, hostB: PodcastVoice) =>
      play(pairSampleId(hostA, hostB), `the ${hostA} & ${hostB} sample`, { hostA, hostB }),
    [play],
  )

  const onAudioEnded = useCallback(() => {
    if (!activeRef.current) return
    activeRef.current = null
    setActiveId(null)
    setPhase('idle')
  }, [])

  const onAudioError = useCallback(() => {
    if (!activeRef.current) return
    activeRef.current = null
    setActiveId(null)
    setPhase('idle')
    setError('Couldn’t decode the podcast voice sample. Try playing it again.')
  }, [])

  useEffect(
    () => () => {
      stop()
      for (const url of cacheRef.current.values()) URL.revokeObjectURL(url)
      cacheRef.current.clear()
    },
    [stop],
  )

  return { activeId, phase, error, audioRef, playVoice, playPair, stop, onAudioEnded, onAudioError }
}
