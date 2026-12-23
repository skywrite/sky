import { useCallback, useEffect, useRef, useState } from 'react'

/** How long a notice stays, with its Undo: the same as a deleted day file's. */
const NOTICE_MS = 8000

export interface NoticeState {
  key: number
  text: string
  /** Something was kept, something was taken away, something failed, or it is still going */
  tone: 'kept' | 'removed' | 'failed' | 'busy'
  /** Takes it back, while it can be */
  undo?: () => void
}

export type Say = (text: string, how: Omit<NoticeState, 'key' | 'text'>) => void

/** What just happened, for a few seconds. A notice belongs to the page it happened on. */
export function useNotice(page: string): { notice: NoticeState | null; say: Say; clear: () => void } {
  const [notice, setNotice] = useState<NoticeState | null>(null)
  const notices = useRef(0)
  const say = useCallback<Say>((text, how) => setNotice({ key: ++notices.current, text, ...how }), [])
  const clear = useCallback(() => setNotice(null), [])
  useEffect(() => {
    if (!notice || notice.tone === 'busy') return
    const timer = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => clear, [page, clear])
  return { notice, say, clear }
}
