import { useEffect, useRef, useState } from 'react'

/** Advance between polls on the browser's own clock. A later server reading can catch up after sleep. */
export function Elapsed({ elapsedMs = 0, compact = false }: { elapsedMs?: number; compact?: boolean }) {
  const start = useRef(performance.now() - elapsedMs)
  const [elapsed, setElapsed] = useState(elapsedMs)
  useEffect(() => {
    start.current = Math.min(start.current, performance.now() - elapsedMs)
  }, [elapsedMs])
  useEffect(() => {
    const tick = () => setElapsed(performance.now() - start.current)
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.floor(Math.max(elapsed, elapsedMs) / 1000)
  return (
    <div className={compact ? 'sky-wizard-note' : 'sky-wizard-clock'} role="timer">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} <small>so far</small>
    </div>
  )
}
