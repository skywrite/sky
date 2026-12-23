import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react'

/** Moving the pointer across a picture flips through its pages; so do the arrow keys. */
export function useFlip(count: number) {
  const [at, setShownAt] = useState<number | null>(null)
  // A press can land before the picture is redrawn, so what it opens is read from here.
  const now = useRef<number | null>(null)
  const set = (page: number | null) => {
    now.current = page
    setShownAt(page)
  }
  const handlers = {
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (count < 2 || event.pointerType === 'touch') return
      const box = event.currentTarget.getBoundingClientRect()
      const along = Math.min(0.999, Math.max(0, (event.clientX - box.left) / box.width))
      set(Math.floor(along * count))
    },
    onPointerLeave: () => set(null),
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (count < 2 || !step) return
    event.preventDefault()
    const from = now.current ?? (step > 0 ? -1 : count)
    set((from + step + count) % count)
  }
  return { at, handlers, onKeyDown, onBlur: () => set(null), now: () => now.current }
}
