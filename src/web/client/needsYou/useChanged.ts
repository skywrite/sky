import { useEffect, useRef, useState } from 'react'

/** True once a value has changed since the page arrived. */
export function useChanged(value: unknown): boolean {
  const last = useRef(value)
  const [changed, setChanged] = useState(false)
  useEffect(() => {
    if (last.current === value) return
    last.current = value
    setChanged(true)
  }, [value])
  return changed
}
