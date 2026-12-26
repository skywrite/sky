import './PersonPhotos.css'
import { Button } from '@mantine/core'
import { type MouseEvent, useEffect, useMemo, useState } from 'react'
import type { ProfilePhoto } from '../../../service/handler/people/types.ts'
import { placeHref } from '../../../service/handler/places/types.ts'
import { attachmentThumbHref } from '../attachments/mediaTypes.ts'
import { MediaViewer, type MediaRenameResult, type MediaViewerItem } from '../attachments/MediaViewer.tsx'
import { useMediaRevisions } from '../attachments/useMediaRevisions.ts'
import { chatHref } from '../chat/routes.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { type Resolved, resolveNames } from '../frontmatter/complete.ts'
import { updateAttachmentMetadata } from '../frontmatter/model.ts'
import { saveFrontmatter } from '../frontmatter/save.ts'
import { momentHrefOf } from '../moments/routes.ts'
import { inPlace } from '../shell/inPlace.ts'
import { formatPhotoShortDate, groupProfilePhotos } from './photoGroups.ts'

const INITIAL_VISIBLE_COUNT = 9

function photoDocHref(docPath: string): string {
  return momentHrefOf(docPath) ?? chatHref(docPath) ?? fileHref(docPath)
}

/**
 * Sectioned Recent Photos timeline on a Person profile page (`/people/:id`).
 * Renders nothing when the person has no linked photos, groups photos by `Month Year · City`
 * hairline dividers, and opens Sky's full in-page `MediaViewer` with a `From` link back to the source entry.
 */
export function PersonPhotos({
  personId,
  personName,
  photos,
  navigate,
  refresh,
  onViewerOpenChange,
}: {
  personId: string
  personName: string
  photos: readonly ProfilePhoto[]
  navigate: (path: string) => void
  refresh: () => Promise<void>
  onViewerOpenChange?: (open: boolean) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [optimisticRenames, setOptimisticRenames] = useState<Record<string, string>>({})
  const [failedThumbs, setFailedThumbs] = useState<Record<string, true>>({})
  // A photo cropped or rotated in the viewer keeps its name; this brings its new picture in.
  useMediaRevisions()
  const [resolved, setResolved] = useState<Record<string, Resolved | null>>({})

  useEffect(() => {
    setExpanded(false)
    setActiveId(null)
    setOptimisticRenames({})
    setFailedThumbs({})
    setResolved({})
  }, [personId])

  useEffect(() => {
    onViewerOpenChange?.(activeId !== null)
  }, [activeId, onViewerOpenChange])

  useEffect(() => {
    return () => onViewerOpenChange?.(false)
  }, [onViewerOpenChange])

  // Apply optimistic renames so the modal never drops to `null` / flickers while `refresh()` is in flight.
  const effectivePhotos = useMemo(
    () =>
      photos.map((photo) => {
        const renamedFile = optimisticRenames[photo.id]
        if (!renamedFile || renamedFile === photo.file) return photo
        return { ...photo, id: `${photo.docPath}::${renamedFile}`, file: renamedFile }
      }),
    [photos, optimisticRenames],
  )

  const visiblePhotos = useMemo(
    () =>
      expanded || effectivePhotos.length <= INITIAL_VISIBLE_COUNT
        ? effectivePhotos
        : effectivePhotos.slice(0, INITIAL_VISIBLE_COUNT),
    [expanded, effectivePhotos],
  )
  const groups = useMemo(() => groupProfilePhotos(visiblePhotos), [visiblePhotos])
  const hiddenCount = effectivePhotos.length - visiblePhotos.length

  const viewerItems = useMemo<MediaViewerItem[]>(
    () =>
      effectivePhotos.map((photo) => ({
        id: photo.id,
        file: photo.file,
        caption: photo.caption,
        rel: photo.rel,
        docPath: photo.docPath,
        docTitle: photo.docTitle,
        docHref: photoDocHref(photo.docPath),
        ...(photo.docDate ? { docDate: photo.docDate } : {}),
      })),
    [effectivePhotos],
  )

  const activePhoto = useMemo(
    () => (activeId ? (effectivePhotos.find((photo) => photo.id === activeId) ?? null) : null),
    [activeId, effectivePhotos],
  )
  const activeRelKey = activePhoto ? `${activePhoto.docPath}\n${activePhoto.rel.join('\n')}` : ''

  useEffect(() => {
    if (!activePhoto || activePhoto.rel.length === 0) return
    let alive = true
    void resolveNames(activePhoto.rel, activePhoto.docPath).then((found) => {
      if (alive) setResolved((prev) => ({ ...prev, ...found }))
    })
    return () => {
      alive = false
    }
  }, [activeRelKey]) // eslint-disable-line react-hooks/exhaustive-deps -- activeRelKey captures docPath + rel

  if (photos.length === 0) return null

  const updateMetadata = async (
    file: string,
    patch: { rel?: string[]; caption?: string },
    explicitDocPath?: string,
  ) => {
    const targetDocPath = explicitDocPath ?? activePhoto?.docPath
    if (!targetDocPath) return
    await saveFrontmatter(targetDocPath, (body) => updateAttachmentMetadata(body, file, patch))
    await refresh()
  }

  const handleRenamed = (result: MediaRenameResult) => {
    if (result.docPath) {
      const oldId = `${result.docPath}::${result.oldFile}`
      const newId = `${result.docPath}::${result.newFile}`
      setOptimisticRenames((prev) => {
        // Re-map any chained renames pointing at oldId to newFile so Undo/multiple renames stay seamless.
        const next: Record<string, string> = {}
        let chained = false
        for (const [origId, curFile] of Object.entries(prev)) {
          if (`${result.docPath}::${curFile}` === oldId) {
            next[origId] = result.newFile
            chained = true
          } else {
            next[origId] = curFile
          }
        }
        if (!chained) next[oldId] = result.newFile
        return next
      })
      setActiveId((cur) => (cur === oldId ? newId : cur))
    }
    void refresh().then(() => {
      setOptimisticRenames({})
    })
  }

  return (
    <section className="sky-people-photos" aria-labelledby="sky-people-photos-heading">
      <div className="sky-people-photos-head">
        <h2 id="sky-people-photos-heading">
          Recent Photos <span className="sky-people-count">{photos.length}</span>
        </h2>
        {photos.length > INITIAL_VISIBLE_COUNT ? (
          <Button size="compact-sm" variant="primary-quiet" onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Show fewer' : `Show all ${photos.length}`}
          </Button>
        ) : null}
      </div>

      <div className="sky-people-photos-groups">
        {groups.map((group) => (
          <div key={group.key} className="sky-people-photo-group">
            <div className="sky-people-photo-divider">
              <span className="sky-people-photo-divider-label">
                {group.monthLabel ? <span className="sky-people-photo-divider-month">{group.monthLabel}</span> : null}
                {group.monthLabel && group.placeLabel ? (
                  <span className="sky-people-photo-divider-dot" aria-hidden="true">
                    ·
                  </span>
                ) : null}
                {group.placeLabel ? (
                  group.placeRef ? (
                    <a
                      href={placeHref(group.placeRef)}
                      className="sky-people-photo-divider-place"
                      onClick={(event: MouseEvent<HTMLAnchorElement>) =>
                        inPlace(event, () => navigate(placeHref(group.placeRef!)))
                      }
                    >
                      {group.placeLabel}
                    </a>
                  ) : (
                    <span className="sky-people-photo-divider-place">{group.placeLabel}</span>
                  )
                ) : null}
              </span>
              <span className="sky-people-photo-divider-rule" aria-hidden="true" />
            </div>

            <div className="sky-people-photos-grid">
              {group.items.map((photo) => {
                const failed = failedThumbs[photo.id]
                const shortDate = formatPhotoShortDate(photo.date)
                return (
                  <figure key={photo.id} className="sky-people-photo-card">
                    <button
                      type="button"
                      className="sky-people-photo-btn"
                      aria-label={`Open ${photo.file}`}
                      onClick={() => setActiveId(photo.id)}
                    >
                      {!failed ? (
                        <img
                          src={attachmentThumbHref(photo.docPath, photo.file, 480)}
                          alt={photo.caption || photo.docTitle}
                          loading="lazy"
                          onError={() => setFailedThumbs((prev) => ({ ...prev, [photo.id]: true }))}
                        />
                      ) : (
                        <span className="sky-people-photo-fallback">
                          <span>{photo.kind === 'video' ? 'Video' : 'Photo'}</span>
                          <span>{photo.file}</span>
                        </span>
                      )}

                      {photo.kind === 'video' ? (
                        <>
                          <span className="sky-people-photo-play" aria-hidden="true">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                              <path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11.12-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z" />
                            </svg>
                          </span>
                          <span className="sky-people-photo-badge">Video</span>
                        </>
                      ) : null}

                      <span className="sky-people-photo-scrim">
                        <span className="sky-people-photo-scrim-title">{photo.docTitle}</span>
                        {shortDate ? <span className="sky-people-photo-scrim-sub">{shortDate}</span> : null}
                      </span>
                    </button>
                  </figure>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {hiddenCount > 0 ? (
        <div className="sky-people-photos-more">
          <Button size="sm" variant="secondary" onClick={() => setExpanded(true)}>
            Show {hiddenCount} more {hiddenCount === 1 ? 'photo' : 'photos'}
          </Button>
        </div>
      ) : null}

      <MediaViewer
        docPath={activePhoto?.docPath ?? ''}
        documentTitle={personName || 'Person'}
        items={viewerItems}
        activeFile={activeId}
        resolved={resolved}
        onSelectFile={setActiveId}
        onClose={() => setActiveId(null)}
        onNavigate={navigate}
        onUpdateMetadata={updateMetadata}
        onRenamed={handleRenamed}
      />
    </section>
  )
}
