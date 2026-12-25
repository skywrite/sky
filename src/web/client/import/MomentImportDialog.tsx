import './MomentImportDialog.css'
import { ActionIcon, Button, Drawer, Modal } from '@mantine/core'
import { sizeLabel } from '../attachments/files.tsx'
import { fileHref } from '../explorer/explorer.tsx'
import { momentHrefOf } from '../moments/routes.ts'
import { inPlace } from '../shell/inPlace.ts'
import type { ImportJob } from './import.tsx'
import { SourceTrashNotice } from './SourceTrashNotice.tsx'
import { subtitle } from './subtitle.ts'

export function MomentImportDialog({
  job,
  files,
  uploading,
  uploadFraction,
  phone,
  error,
  canSwitchToOtherKind,
  onClose,
  onCancelImport,
  onRetry,
  onEditDetails,
  onSwitchToOtherKind,
  onOpenMoment,
  onRefresh,
}: {
  job: ImportJob | null
  files: ReadonlyArray<{ name: string; size: number }>
  uploading: boolean
  uploadFraction: number
  phone: boolean
  error: string | null
  canSwitchToOtherKind: boolean
  onClose: () => void
  onCancelImport: () => void
  onRetry: () => void
  onEditDetails: () => void
  onSwitchToOtherKind: () => void
  onOpenMoment: (href: string, jobId?: string) => void
  onRefresh?: () => void
}) {
  const Title = phone ? Drawer.Title : Modal.Title
  const state = job?.state ?? 'new'
  const failed = Boolean(error) || state === 'failed'
  const cancelled = state === 'cancelled'
  const done = state === 'done'
  const busy = !failed && !cancelled && !done

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
  const metaSummary = job?.readback.summary ?? (files.length === 1 ? '1 file' : `${files.length} files`)
  const heading = done
    ? 'Moment ready'
    : failed
      ? 'Moment did not finish'
      : cancelled
        ? 'Moment cancelled'
        : 'Processing moment'

  const statusLine = (() => {
    if (uploading)
      return `Uploading ${files.length === 1 ? 'file' : `${files.length} files`} · ${Math.round(uploadFraction * 100)}%`
    if (failed) return error ?? job?.error ?? job?.line ?? 'Could not save this moment.'
    if (cancelled) return 'Processing was cancelled.'
    if (done) return `Opening ${job?.title ?? 'your moment'}…`
    if (job?.stage) {
      const tick = job.tick
      const progress =
        tick && tick.total !== null
          ? `${tick.done} of ${tick.total}${tick.unit ? ` ${tick.unit}` : ''}`
          : tick
            ? `${tick.done}${tick.unit ? ` ${tick.unit}` : ''}`
            : null
      return [job.stage.label, job.stage.detail, progress].filter(Boolean).join(' · ')
    }
    return `Preparing ${files.length === 1 ? 'photo' : `${files.length} photos & clips`}…`
  })()

  const resultHref = job?.result?.file ? (momentHrefOf(job.result.file) ?? fileHref(job.result.file)) : null

  return (
    <div className={`sky-confirm sky-moment-import${phone ? ' sky-sheet' : ''}`}>
      {phone && <div className="sky-sheet-handle" />}
      <div className="sky-confirm-head">
        <div className="sky-confirm-head-row">
          <div className="sky-confirm-head-text">
            <div className="sky-confirm-title-row">
              <Title className="sky-confirm-title" tabIndex={-1} data-autofocus="">
                {heading}
              </Title>
            </div>
            <div className="sky-confirm-file">
              {subtitle({
                names: files.map((file) => file.name),
                bytes: totalBytes,
                selection: false,
                summary: metaSummary,
              })}
            </div>
          </div>
          <ActionIcon size="lg" className="sky-confirm-close" aria-label="Close" onClick={onClose}>
            <span aria-hidden="true">×</span>
          </ActionIcon>
        </div>
      </div>

      <div className="sky-confirm-scroll">
        <div className="sky-confirm-content">
          <div
            className="sky-moment-import-status"
            data-state={failed ? 'failed' : done ? 'done' : 'busy'}
            role={failed ? 'alert' : 'status'}
          >
            {busy && <span className="sky-confirm-pulse sky-moment-import-pulse" aria-hidden="true" />}
            <span>{statusLine}</span>
          </div>

          {files.length > 0 && (
            <ul className="sky-confirm-files sky-moment-import-files" aria-label="Media files">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`}>
                  <span>{file.name}</span>
                  <span>{sizeLabel(file.size)}</span>
                </li>
              ))}
            </ul>
          )}

          {busy && (
            <p className="sky-moment-import-hint">
              Sky is reading capture times, resolving locations, naming each file, and picking a moment title. It will
              open automatically as soon as it’s ready.
            </p>
          )}

          {job?.sourceTrash && (
            <SourceTrashNotice jobId={job.id} sourceTrash={job.sourceTrash} onRestored={onRefresh} />
          )}
        </div>
      </div>

      <div className="sky-confirm-footer">
        <div className="sky-confirm-footer-row">
          {busy && canSwitchToOtherKind && (
            <button type="button" className="sky-confirm-link-btn" onClick={onSwitchToOtherKind}>
              Import as Message or Notes instead
            </button>
          )}
          <div className="sky-confirm-footer-actions">
            {busy ? (
              <>
                <Button onClick={onCancelImport}>Cancel</Button>
                <Button variant="secondary" disabled={uploading || state !== 'running'} onClick={onClose}>
                  Run in background
                </Button>
              </>
            ) : failed ? (
              <>
                <Button onClick={onClose}>Close</Button>
                <Button variant="secondary" onClick={onEditDetails}>
                  Edit details
                </Button>
                <Button variant="primary" onClick={onRetry}>
                  Retry
                </Button>
              </>
            ) : done && resultHref ? (
              <>
                <Button onClick={onClose}>Close</Button>
                <Button
                  variant="primary"
                  component="a"
                  href={resultHref}
                  onClick={(event) => {
                    inPlace(event, () => onOpenMoment(resultHref, job?.id))
                  }}
                >
                  Open moment
                </Button>
              </>
            ) : (
              <Button onClick={onClose}>Close</Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
