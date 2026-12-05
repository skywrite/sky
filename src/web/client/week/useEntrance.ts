import { useEffect, useState } from 'react'

/**
 * True while a list is new on screen, so its rows can arrive once. Scoping the arrival to this
 * moment matters where rows are moved afterwards: a row put back into the page would play its
 * arrival again, and an animation that still applied would hold a dragged row in place.
 */
export function useEntrance(ms = 700): boolean {
  const [entering, setEntering] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setEntering(false), ms)
    return () => clearTimeout(timer)
  }, [ms])
  return entering
}
