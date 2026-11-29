import type { MouseEvent } from 'react'

/** An ordinary click turns the page in place; a modified one keeps the link's own behavior. */
export function inPlace(event: MouseEvent<HTMLAnchorElement>, go: () => void) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return
  event.preventDefault()
  go()
}
