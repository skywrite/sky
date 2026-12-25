import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * The row that is open over a list, read from the address. It stays as it was when it was opened, whatever
 * the list learns meanwhile: saving an older version is refused, so nobody settles something they haven't seen.
 */
export function useOpenRow<Row extends { id: string }>({
  open,
  live,
  list,
  hrefOf,
  keep,
  navigate,
}: {
  /** The open row's id, from the address */
  open: string | null
  /** The rows that can be opened */
  live: Row[]
  /** The list's own address */
  list: string
  hrefOf: (id: string) => string
  /** Whether a row that left the list may still be shown, such as while it is being saved */
  keep: (row: Row) => boolean
  navigate: (to: string, replace?: boolean) => void
}) {
  const [held, setHeld] = useState<Row | null>(null)
  const found = live.find(({ id }) => id === open)
  if (open === null ? held : found && held?.id !== open) setHeld(open === null ? null : found!)
  const shown = held?.id === open && held && keep(held) ? held : null
  const pushed = useRef(false)
  const from = useRef<Element | null>(null)
  // What is open right now, for work that finishes after the person has closed it or left the page.
  const opened = useRef<string | null>(null)
  useEffect(() => {
    opened.current = open
    if (open === null) {
      pushed.current = false
      // Closed, the keyboard goes on where it left the list.
      if (from.current instanceof HTMLElement) from.current.focus({ preventScroll: true })
      from.current = null
    }
    return () => {
      opened.current = null
    }
  }, [open])
  return {
    held,
    shown,
    isOpen: useCallback((id: string) => opened.current === id, []),
    openRow: useCallback(
      (id: string) => {
        pushed.current = true
        from.current = document.activeElement
        navigate(hrefOf(id))
      },
      [hrefOf, navigate],
    ),
    /** Another row takes this one's place, or a newer version of it does. */
    swap: (row: Row) => {
      setHeld(row)
      if (row.id !== open) navigate(hrefOf(row.id), true)
    },
    closeRow: useCallback(() => {
      // Back leads to the list when the thing was opened from it.
      if (pushed.current) history.back()
      else navigate(list, true)
      pushed.current = false
    }, [list, navigate]),
  }
}
