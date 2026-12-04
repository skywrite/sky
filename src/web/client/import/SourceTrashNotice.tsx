import { Button } from '@mantine/core'
import { useState } from 'react'
import type { SourceTrashState } from '../../../service/handler/import/sourceFiles.ts'

async function restoreTrashedSources(jobId: string): Promise<void> {
  const response = await fetch(`/import/${jobId}/restore-source`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  const body = (await response.json().catch(() => ({}))) as { message?: string }
  if (!response.ok) throw new Error(body.message ?? `Could not put the file back (${response.status}).`)
}

export function SourceTrashNotice({
  jobId,
  sourceTrash,
  onRestored,
}: {
  jobId: string
  sourceTrash?: SourceTrashState
  onRestored?: () => void
}) {
  const [restoring, setRestoring] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!sourceTrash || (sourceTrash.trashed.length === 0 && sourceTrash.failed.length === 0)) return null

  const { trashed, failed, restored } = sourceTrash
  const folders = [...new Set(trashed.map((item) => item.where))]
  const trashedLine =
    trashed.length === 1
      ? restored
        ? `Put “${trashed[0].name}” back in ${trashed[0].where}.`
        : `Moved “${trashed[0].name}” from ${trashed[0].where} to Trash.`
      : restored
        ? `Put ${trashed.length} original files back.`
        : folders.length === 1
          ? `Moved ${trashed.length} original files from ${folders[0]} to Trash.`
          : `Moved ${trashed.length} original files to Trash.`

  const restore = async () => {
    setRestoring(true)
    setError(null)
    try {
      await restoreTrashedSources(jobId)
      onRestored?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      onRestored?.()
    } finally {
      setRestoring(false)
    }
  }

  return (
    <div className="sky-source-trash-notice">
      {trashed.length > 0 && (
        <div className="sky-source-trash-row" role="status">
          <span>{trashedLine}</span>
          {!restored && (
            <Button size="compact-sm" variant="secondary" disabled={restoring} onClick={() => void restore()}>
              {restoring ? 'Putting back…' : 'Put back'}
            </Button>
          )}
        </div>
      )}
      {failed.map((item) => (
        <p key={`${item.where}:${item.name}`} className="sky-rail-problem" role="alert">
          Could not move “{item.name}” from {item.where} to Trash: {item.reason}. Your import is saved.
        </p>
      ))}
      {error && (
        <p className="sky-rail-problem" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
