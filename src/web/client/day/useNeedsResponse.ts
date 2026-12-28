import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReplyStats } from '#lib/needsResponse/activity.ts'
import type { Tonight } from '#lib/needsResponse/store.ts'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import type { NeedsResponseMoveKind } from '../../../service/handler/day/needsResponseMove.ts'
import type { DayData } from './day.tsx'

const POLL_MS = 60_000
const UNDO_MS = 8_000
const REMOVE_ANIM_MS = 220

export type NeedsResponseDismissKind = 'responded' | 'dismissed'
export type { NeedsResponseMoveKind }

/** What the service sends back: the list as it now stands, the points earned today, and how tonight's moon stands. */
interface NeedsResponseUpdate {
  items?: NeedsResponseItem[]
  hasMissed?: boolean
  todayPoints?: number
  weekPoints?: number
  tonight?: Tonight
  stats?: ReplyStats
}

interface MoveResponse {
  view?: DayData
  needsResponse?: NeedsResponseUpdate
  undo?: string
  message?: string
  error?: string
}

export type NeedsResponseUndo =
  | {
      kind: 'clear'
      key: string
      id: string
      sender: string
      how: NeedsResponseDismissKind
    }
  | {
      kind: 'move'
      key: string
      id: string
      moveId: string
      sender: string
      destination: NeedsResponseMoveKind
      message: string
    }

export type NeedsResponseMoveOutcome = { ok: true; message: string } | { ok: false; error: string }

export function useNeedsResponse({
  enabled,
  ymd,
  onDayView,
  otherUndo,
  dismissOtherUndo,
}: {
  enabled: boolean
  ymd?: string
  onDayView?: (view: DayData) => void
  otherUndo?: unknown
  dismissOtherUndo?: () => void
}) {
  const [items, setItems] = useState<NeedsResponseItem[]>([])
  const [hasMissed, setHasMissed] = useState(false)
  const [todayPoints, setTodayPoints] = useState(0)
  const [weekPoints, setWeekPoints] = useState(0)
  const [stats, setStats] = useState<ReplyStats>()
  const [tonight, setTonight] = useState<Tonight | null>(null)
  const [removing, setRemoving] = useState<Record<string, boolean>>({})
  const [moving, setMoving] = useState<Record<string, boolean>>({})
  const [undo, setUndo] = useState<NeedsResponseUndo | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const undoSeq = useRef(0)
  const readSeq = useRef(0)
  const onDayViewRef = useRef(onDayView)
  onDayViewRef.current = onDayView
  const dismissOtherUndoRef = useRef(dismissOtherUndo)
  dismissOtherUndoRef.current = dismissOtherUndo

  const take = useCallback((data: NeedsResponseUpdate) => {
    // A poll started before an edit must not replace its result.
    readSeq.current++
    if (Array.isArray(data.items)) setItems(data.items)
    setHasMissed(Boolean(data.hasMissed))
    if (typeof data.todayPoints === 'number') setTodayPoints(data.todayPoints)
    if (typeof data.weekPoints === 'number') setWeekPoints(data.weekPoints)
    setTonight(data.tonight ?? null)
    setStats(data.stats)
  }, [])

  const load = useCallback(async () => {
    const seq = ++readSeq.current
    try {
      const response = await fetch('/day/needs-response')
      if (!response.ok) return
      const data = (await response.json()) as NeedsResponseUpdate
      if (seq === readSeq.current) take(data)
    } catch {
      // Transient service error: keep existing items intact.
    }
  }, [take])

  useEffect(() => {
    if (!enabled) {
      setItems([])
      setHasMissed(false)
      setTodayPoints(0)
      setWeekPoints(0)
      setTonight(null)
      setStats(undefined)
      return
    }
    let alive = true
    const refresh = () => {
      if (!alive || document.visibilityState === 'hidden') return
      void load()
    }
    void load()
    const timer = setInterval(refresh, POLL_MS)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      readSeq.current++
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [enabled, load])

  useEffect(() => {
    return () => {
      if (undoTimer.current) clearTimeout(undoTimer.current)
    }
  }, [])

  const dismissUndo = useCallback(() => {
    setUndo(null)
    if (undoTimer.current) {
      clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
  }, [])

  useEffect(() => {
    if (otherUndo) dismissUndo()
  }, [otherUndo, dismissUndo])

  const armUndo = useCallback(() => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS)
  }, [])

  /** While something covers the page, Undo keeps; its seconds start over when the page is back. */
  const holdUndo = useCallback(() => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
    return () => {
      setUndo((now) => now && { ...now, key: `${now.id}:${++undoSeq.current}` })
      armUndo()
    }
  }, [armUndo])

  const clearItem = useCallback(
    async (item: NeedsResponseItem, how: NeedsResponseDismissKind) => {
      setOpenError(null)
      setRemoving((prev) => ({ ...prev, [item.id]: true }))
      try {
        const [response] = await Promise.all([
          fetch('/day/needs-response/dismiss', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: item.id, version: item.version, how }),
          }),
          new Promise((resolve) => setTimeout(resolve, REMOVE_ANIM_MS)),
        ])
        if (response.ok) {
          const data = (await response.json()) as NeedsResponseUpdate
          take(data)
          dismissOtherUndoRef.current?.()
          const key = `${item.id}:${++undoSeq.current}`
          setUndo({ kind: 'clear', key, id: item.id, sender: item.sender, how })
          armUndo()
        }
      } finally {
        setRemoving((prev) => {
          const next = { ...prev }
          delete next[item.id]
          return next
        })
      }
    },
    [take, armUndo],
  )

  const moveItem = useCallback(
    async (
      item: NeedsResponseItem,
      kind: NeedsResponseMoveKind,
      options?: { animate?: boolean },
    ): Promise<NeedsResponseMoveOutcome> => {
      const animate = options?.animate !== false
      const destination = kind === 'reminders' ? 'Reminders' : 'To-dos'
      if (animate) setOpenError(null)
      setMoving((prev) => ({ ...prev, [item.id]: true }))
      try {
        const response = await fetch('/day/needs-response/move', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: item.id,
            version: item.version,
            kind,
            requestId: crypto.randomUUID(),
            ...(ymd ? { day: ymd } : {}),
          }),
        })
        const data = (await response.json().catch(() => null)) as MoveResponse | null
        if (!response.ok || !data?.needsResponse || !data.undo) {
          if (data?.view) onDayViewRef.current?.(data.view)
          if (data?.needsResponse) take(data.needsResponse)
          const error = data?.error ?? `Could not move ${item.sender} to ${destination}. Try again.`
          if (animate) setOpenError(error)
          return { ok: false, error }
        }
        if (animate) {
          setRemoving((prev) => ({ ...prev, [item.id]: true }))
          await new Promise((resolve) => setTimeout(resolve, REMOVE_ANIM_MS))
        }
        take(data.needsResponse)
        if (data.view) onDayViewRef.current?.(data.view)
        dismissOtherUndoRef.current?.()
        const message = data.message ?? `Moved to ${destination} — ${item.sender}`
        const key = `${item.id}:${++undoSeq.current}`
        setUndo({ kind: 'move', key, id: item.id, moveId: data.undo, sender: item.sender, destination: kind, message })
        armUndo()
        return { ok: true, message }
      } catch {
        const error = `Could not move ${item.sender} to ${destination}. Check your connection and try again.`
        if (animate) setOpenError(error)
        return { ok: false, error }
      } finally {
        setMoving((prev) => {
          const next = { ...prev }
          delete next[item.id]
          return next
        })
        setRemoving((prev) => {
          if (!prev[item.id]) return prev
          const next = { ...prev }
          delete next[item.id]
          return next
        })
      }
    },
    [ymd, take, armUndo],
  )

  const revertUndo = useCallback(async () => {
    if (!undo) return
    const held = undo
    dismissUndo()
    setOpenError(null)
    try {
      if (held.kind === 'move') {
        const response = await fetch('/day/needs-response/move/undo', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: held.moveId }),
        })
        const data = (await response.json().catch(() => null)) as MoveResponse | null
        if (response.ok && data?.needsResponse) {
          take(data.needsResponse)
          if (data.view) onDayViewRef.current?.(data.view)
        } else {
          if (data?.view) onDayViewRef.current?.(data.view)
          if (data?.needsResponse) take(data.needsResponse)
          setOpenError(data?.error ?? `Could not undo moving ${held.sender}.`)
        }
        return
      }
      const response = await fetch('/day/needs-response/undismiss', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: held.id }),
      })
      if (response.ok) {
        const data = (await response.json()) as NeedsResponseUpdate
        take(data)
      }
    } catch {
      void load()
    }
  }, [undo, dismissUndo, load, take])

  const openInApp = useCallback(async (item: NeedsResponseItem) => {
    setOpenError(null)
    try {
      const response = await fetch('/day/needs-response/open', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: item.id }),
      })
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: string } | null
        setOpenError(data?.error ?? `Could not open ${item.source} right now.`)
      }
    } catch {
      setOpenError(`Could not open ${item.source} right now.`)
    }
  }, [])

  return {
    items,
    hasMissed,
    onAdded: take,
    stats,
    reload: load,
    todayPoints,
    weekPoints,
    tonight,
    removing,
    moving,
    undo,
    openError,
    clearItem,
    moveItem,
    revertUndo,
    dismissUndo,
    holdUndo,
    openInApp,
  }
}
