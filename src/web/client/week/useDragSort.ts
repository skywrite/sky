import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { clampTravel, landingIndex, landingOffset, placeAt, type RowBox, rowShifts } from './dragOrder.ts'

/** How long a released row takes to settle into its place. */
const LANDING_MS = 170
/** Travel before a press on the grip becomes a drag. */
const GRIP_SLOP = 4
/** Travel before a press on the row itself does: more, and mostly up or down, so text is still clicked and selected. */
const BODY_SLOP = 7
/** How near the scrolling edge the pointer starts the list moving, and how fast. */
const EDGE = 44
const EDGE_SPEED = 9

interface Held {
  id: string
  startX: number
  startY: number
  x: number
  y: number
  /** Pressed on the row's words instead of its grip. */
  body: boolean
  active: boolean
  from: number
  to: number
  boxes: RowBox[]
  scroll: HTMLElement | null
  /** The list's scroll position when the row lifted. */
  scrolled: number
  /** Stops listening for the rest of this press. */
  stop: () => void
}

export interface DragSort {
  /** The row in hand, while one is. */
  lifted: string | null
  /** For the list element: marks it while a row is in hand. */
  list: { 'data-sorting'?: true }
  /** The place a row holds, counting from zero: while a row is in hand, where each would be if it were dropped now. */
  place: (id: string) => number
  /** For each row element. */
  row: (id: string) => {
    ref: (element: HTMLElement | null) => void
    style?: CSSProperties
    'data-lifted'?: true
  }
  /** For the row's grip: drag it, or move the row with the Up and Down arrow keys while it has the keys. */
  grip: (id: string) => {
    ref: (element: HTMLElement | null) => void
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  }
  /** For the row's words: with a mouse, a press that heads up or down lifts the row too. */
  body: (id: string) => { onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void }
}

/**
 * Sorting a short list by dragging its rows. The row in hand follows the pointer, the rows it
 * passes slide out of its way, and letting go settles it and reports the move. Escape puts it
 * back. The list scrolls when the pointer nears the edge of the nearest `scroller`.
 */
export function useDragSort(
  ids: string[],
  onMove: (id: string, to: number) => void,
  options: { disabled?: boolean; scroller?: string } = {},
): DragSort {
  const rows = useRef(new Map<string, HTMLElement>())
  const grips = useRef(new Map<string, HTMLElement>())
  const held = useRef<Held | null>(null)
  const frame = useRef(0)
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clearSwallow = useRef<(() => void) | null>(null)
  /** The row that has landed, until the list is drawn in its new order. */
  const landed = useRef<HTMLElement | null>(null)
  const refocus = useRef<string | null>(null)
  const order = useRef(ids)
  order.current = ids
  const move = useRef(onMove)
  move.current = onMove
  const scroller = useRef(options.scroller)
  scroller.current = options.scroller
  const [view, setView] = useState<{ id: string; from: number; to: number; shifts: number[] } | null>(null)

  // The landed row gives up its place under the pointer in the same paint that draws the new order.
  useLayoutEffect(() => {
    if (view || !landed.current) return
    landed.current.style.transform = ''
    delete landed.current.dataset.landing
    landed.current = null
  })
  // A row moved with the keys keeps them: the same grip, in its new place.
  useEffect(() => {
    if (!refocus.current) return
    grips.current.get(refocus.current)?.focus()
    refocus.current = null
  })
  // A list that goes away mid-drag leaves nothing listening.
  useEffect(
    () => () => {
      held.current?.stop()
      held.current = null
      clearTimeout(settle.current)
      clearSwallow.current?.()
    },
    [],
  )

  const travel = (state: Held) => state.y - state.startY + (state.scroll ? state.scroll.scrollTop - state.scrolled : 0)

  /** Keeps the row under the pointer and opens the place nearest to it. */
  const follow = (state: Held) => {
    const row = rows.current.get(state.id)
    const delta = travel(state)
    if (row) row.style.transform = `translateY(${clampTravel(state.boxes, state.from, delta)}px)`
    const to = landingIndex(state.boxes, state.from, delta)
    if (to === state.to) return
    state.to = to
    setView({ id: state.id, from: state.from, to, shifts: rowShifts(state.boxes, state.from, to) })
  }

  const edge = () => {
    const state = held.current
    if (!state?.active) return
    if (state.scroll) {
      const bounds = state.scroll.getBoundingClientRect()
      const speed = state.y < bounds.top + EDGE ? -EDGE_SPEED : state.y > bounds.bottom - EDGE ? EDGE_SPEED : 0
      if (speed) {
        state.scroll.scrollTop += speed
        follow(state)
      }
    }
    frame.current = requestAnimationFrame(edge)
  }

  /** Lifts the row: every row is measured once, at rest. */
  const lift = (state: Held): boolean => {
    const list = order.current
    const from = list.indexOf(state.id)
    const boxes = list.map((id) => rows.current.get(id)?.getBoundingClientRect())
    if (from < 0 || boxes.some((box) => !box)) return false
    const row = rows.current.get(state.id)!
    state.from = from
    state.to = from
    state.boxes = boxes.map((box) => ({ top: box!.top, height: box!.height }))
    state.scroll = scroller.current ? row.closest<HTMLElement>(scroller.current) : null
    state.scrolled = state.scroll?.scrollTop ?? 0
    state.active = true
    // A press on the words began a text selection and gave them the keys; a drag wants neither.
    getSelection()?.removeAllRanges()
    const focused = document.activeElement
    if (state.body && focused instanceof HTMLElement && row.contains(focused)) focused.blur()
    setView({ id: state.id, from, to: from, shifts: rowShifts(state.boxes, from, from) })
    frame.current = requestAnimationFrame(edge)
    return true
  }

  /** Lets go: the row settles where it was dropped, or back home, and then the move is reported. */
  const release = (keep: boolean, stillHeld = false) => {
    const state = held.current
    held.current = null
    state?.stop()
    cancelAnimationFrame(frame.current)
    if (!state?.active) return
    const to = keep ? state.to : state.from
    const row = rows.current.get(state.id)
    setView({ id: state.id, from: state.from, to, shifts: rowShifts(state.boxes, state.from, to) })
    if (row) {
      row.dataset.landing = 'true'
      row.style.transform = `translateY(${landingOffset(state.boxes, state.from, to)}px)`
    }
    // The press that ends a drag is not a click on whatever lies under it. When Escape cancels
    // while the button is still down, wait for the release before clearing the guard.
    clearSwallow.current?.()
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      clearTimeout(timer)
      window.removeEventListener('click', swallow, true)
      window.removeEventListener('pointerup', disarmSoon, true)
      window.removeEventListener('pointercancel', disarmSoon, true)
      window.removeEventListener('blur', disarmSoon)
      window.removeEventListener('pointerdown', cleanup, true)
      if (clearSwallow.current === cleanup) clearSwallow.current = null
    }
    const swallow = (event: MouseEvent) => {
      event.stopPropagation()
      event.preventDefault()
      cleanup()
    }
    const disarmSoon = () => {
      window.removeEventListener('pointerup', disarmSoon, true)
      window.removeEventListener('pointercancel', disarmSoon, true)
      window.removeEventListener('blur', disarmSoon)
      timer = setTimeout(cleanup, 0)
    }
    clearSwallow.current = cleanup
    window.addEventListener('click', swallow, { capture: true, once: true })
    if (stillHeld) {
      window.addEventListener('pointerup', disarmSoon, true)
      window.addEventListener('pointercancel', disarmSoon, true)
      window.addEventListener('blur', disarmSoon)
      window.addEventListener('pointerdown', cleanup, true)
    } else {
      timer = setTimeout(cleanup, 0)
    }
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    settle.current = setTimeout(
      () => {
        settle.current = undefined
        landed.current = row ?? null
        setView(null)
        if (to !== state.from) move.current(state.id, to)
      },
      still ? 0 : LANDING_MS,
    )
  }

  const press = (id: string, body: boolean) => (event: ReactPointerEvent<HTMLElement>) => {
    if (options.disabled || event.button !== 0 || held.current || settle.current) return
    if (body) {
      const target = event.target as HTMLElement
      // The grip answers every pointer; the words answer a mouse only, since a finger there scrolls.
      if (event.pointerType !== 'mouse' || target.closest('button, a, input, textarea')) return
      // Words being typed in keep their presses: a drag across them selects text.
      const editing = target.closest<HTMLElement>('[contenteditable="true"]')
      if (editing && editing === document.activeElement) return
    }
    const onPointerMove = (moved: PointerEvent) => {
      const state = held.current
      if (!state) return
      state.x = moved.clientX
      state.y = moved.clientY
      if (!state.active) {
        const dx = Math.abs(state.x - state.startX)
        const dy = Math.abs(state.y - state.startY)
        if (state.body) {
          // Sideways is a text selection: the row stays put, and the press is the words' own.
          if (dx > BODY_SLOP && dx >= dy) return release(false)
          if (dy <= BODY_SLOP || dy <= dx) return
        } else if (Math.hypot(dx, dy) <= GRIP_SLOP) return
        if (!lift(state)) return release(false)
      }
      moved.preventDefault()
      follow(state)
    }
    const onPointerUp = () => release(true)
    const onPointerCancel = () => release(false)
    // Escape puts the row back, and is not also heard by the dialog around the list.
    const onKey = (key: globalThis.KeyboardEvent) => {
      if (key.key !== 'Escape' || !held.current?.active) return
      key.preventDefault()
      key.stopPropagation()
      release(false, true)
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKey, true)
    held.current = {
      id,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      body,
      active: false,
      from: 0,
      to: 0,
      boxes: [],
      scroll: null,
      scrolled: 0,
      stop: () => {
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerCancel)
        window.removeEventListener('keydown', onKey, true)
      },
    }
  }

  return {
    lifted: view?.id ?? null,
    list: view ? { 'data-sorting': true } : {},
    place: (id) => {
      const index = ids.indexOf(id)
      return view ? placeAt(index, view.from, view.to) : index
    },
    row: (id) => {
      const shift = view && id !== view.id ? (view.shifts[ids.indexOf(id)] ?? 0) : 0
      return {
        ref: (element) => {
          if (element) rows.current.set(id, element)
          else rows.current.delete(id)
        },
        ...(shift ? { style: { transform: `translateY(${shift}px)` } } : {}),
        ...(view?.id === id ? { 'data-lifted': true as const } : {}),
      }
    },
    grip: (id) => ({
      ref: (element) => {
        if (element) grips.current.set(id, element)
        else grips.current.delete(id)
      },
      onPointerDown: press(id, false),
      onKeyDown: (event) => {
        if (options.disabled || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
        event.preventDefault()
        const from = ids.indexOf(id)
        const to = from + (event.key === 'ArrowUp' ? -1 : 1)
        if (from < 0 || to < 0 || to >= ids.length) return
        refocus.current = id
        onMove(id, to)
      },
    }),
    body: (id) => ({ onPointerDown: press(id, true) }),
  }
}
