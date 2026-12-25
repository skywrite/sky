import { useLayoutEffect, useRef } from 'react'

const tops = (box: HTMLElement) =>
  new Map(
    [...box.querySelectorAll<HTMLElement>('[data-glide]')].map((row) => [
      row.dataset.glide!,
      row.getBoundingClientRect().top,
    ]),
  )

/**
 * Rows move to their new places when the same list is arranged another way, so it is plain that they are
 * the same ones. Call `glide` right before the change. A page that just loads shows its rows in place.
 */
export function useGlide<Box extends HTMLElement>(arrangement: unknown) {
  const list = useRef<Box>(null)
  const before = useRef<Map<string, number> | null>(null)
  const glide = () => {
    if (list.current) before.current = tops(list.current)
  }
  useLayoutEffect(() => {
    const from = before.current
    before.current = null
    if (!from || !list.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const now = tops(list.current)
    for (const row of list.current.querySelectorAll<HTMLElement>('[data-glide]')) {
      const was = from.get(row.dataset.glide!)
      const easing = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
      if (was === undefined) row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing })
      else
        row.animate([{ transform: `translateY(${was - now.get(row.dataset.glide!)!}px)` }, { transform: 'none' }], {
          duration: 480,
          easing,
        })
    }
  }, [arrangement])
  return { list, glide }
}
