import { useCallback, useState } from 'react'

/** Less than this is rounding, not something left to read. */
const SLACK_PX = 4

/**
 * Whether a scrolling box has more below what it shows, as it scrolls and as its content grows.
 * `box` is the ref of the scrolling element; the content is its one child, so a change in its height is seen.
 */
export function useScrollOverflow() {
  const [more, setMore] = useState(false)
  const box = useCallback((element: HTMLElement | null) => {
    if (!element) return
    const measure = () => setMore(element.scrollHeight - element.clientHeight - element.scrollTop > SLACK_PX)
    measure()
    element.addEventListener('scroll', measure, { passive: true })
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    if (element.firstElementChild) observer.observe(element.firstElementChild)
    return () => {
      element.removeEventListener('scroll', measure)
      observer.disconnect()
    }
  }, [])
  return { box, more }
}
