import { useEffect, useRef, useState } from 'react'
import type { SourceTrashState } from '../../../service/handler/import/sourceFiles.ts'

const TOAST_MS = 8000

export interface TrashedImportToast {
  key: number
  jobId: string
  sourceTrash: SourceTrashState
}

function trashedMessage(sourceTrash: SourceTrashState, restored: boolean): string {
  const { trashed } = sourceTrash
  const folders = [...new Set(trashed.map((item) => item.where))]
  if (trashed.length === 1) {
    return restored
      ? `Put “${trashed[0]!.name}” back in ${trashed[0]!.where}.`
      : `Moved “${trashed[0]!.name}” from ${trashed[0]!.where} to Trash.`
  }
  if (restored) return `Put ${trashed.length} original files back.`
  return folders.length === 1
    ? `Moved ${trashed.length} original files from ${folders[0]} to Trash.`
    : `Moved ${trashed.length} original files to Trash.`
}

/** Temporary Undo toast shown after a Day-drop Moment verifies copies and moves originals to Trash. */
export function SourceTrashToast({ toast, onDismiss }: { toast: TrashedImportToast; onDismiss: () => void }) {
  const [restoring, setRestoring] = useState(false)
  const [restored, setRestored] = useState(Boolean(toast.sourceTrash.restored))
  const [error, setError] = useState<string | null>(null)
  const dismissRef = useRef(onDismiss)
  dismissRef.current = onDismiss
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    if (error || restoring) return
    const timer = window.setTimeout(() => dismissRef.current(), restored ? 3000 : TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [error, restoring, restored])

  const putBack = async () => {
    setRestoring(true)
    setError(null)
    try {
      const response = await fetch(`/import/${encodeURIComponent(toast.jobId)}/restore-source`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      const body = (await response.json().catch(() => ({}))) as { message?: string }
      if (!aliveRef.current) return
      if (!response.ok) throw new Error(body.message ?? `Could not put the file back (${response.status}).`)
      setRestored(true)
    } catch (err) {
      if (aliveRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (aliveRef.current) setRestoring(false)
    }
  }

  return (
    <div className="sky-undo sky-doc-undo" data-failed={error ? 'true' : undefined}>
      <span className="sky-undo-text" role={error ? 'alert' : 'status'}>
        {error ?? trashedMessage(toast.sourceTrash, restored)}
      </span>
      {!restored && !error && (
        <button type="button" className="sky-undo-btn" disabled={restoring} onClick={() => void putBack()}>
          {restoring ? 'Putting back…' : 'Put back'}
        </button>
      )}
      {error && (
        <button type="button" className="sky-undo-btn" onClick={onDismiss}>
          Dismiss
        </button>
      )}
      {!error && (
        <span className="sky-undo-track">
          <span className="sky-undo-fill" />
        </span>
      )}
    </div>
  )
}
