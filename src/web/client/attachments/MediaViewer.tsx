import './MediaViewer.css'
import { ActionIcon, Button, Modal, Textarea, TextInput } from '@mantine/core'
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PhotoEdit } from '#universal/photos/edit.ts'
import {
  blankPlace,
  type Coordinates,
  type MapsConfig,
  placeHref,
  placeMapHref,
  type PlaceSummary,
} from '../../../service/handler/places/types.ts'
import { type Completion, fetchCompletions, type Resolved } from '../frontmatter/complete.ts'
import type { AttachmentEntry } from '../frontmatter/model.ts'
import { hrefOf } from '../frontmatter/rows.tsx'
import { PlacesMap } from '../places/placesMap.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { findNearestFaceRegion, type PersonHoverTarget, regionMatchesPerson } from './faceHover.ts'
import { bumpMediaRevision } from './mediaRevision.ts'
import {
  attachmentDescribeHref,
  attachmentDisplayHref,
  attachmentEditHref,
  attachmentHistoryHref,
  attachmentHistoryRevealHref,
  attachmentRestoreHref,
  attachmentFaceAnalyzeHref,
  attachmentFileHref,
  attachmentLocationHref,
  attachmentMetaHref,
  type AttachmentOrigin,
  attachmentRenameHref,
  attachmentRevealHref,
  attachmentThumbHref,
  formatDuration,
  isMessageDocumentPath,
  isPhotoName,
  isVideoName,
  suggestPersonFilename,
} from './mediaTypes.ts'
import { PhotoEditor } from './PhotoEditor.tsx'
import { PhotoHistory, type PhotoVersion } from './PhotoHistory.tsx'
import { useMediaRevisions } from './useMediaRevisions.ts'

interface MediaMetaPayload {
  kind: 'photo' | 'video' | 'other'
  origin?: AttachmentOrigin
  canRename?: boolean
  /** True when Sky can save a cropped or rotated copy of this photo in its own format */
  canEdit?: boolean
  /** Why it cannot, in words for the person */
  editBlocked?: string
  allowAutoFaceRecognition?: boolean
  width?: number
  height?: number
  durationSeconds?: number
  revealLabel: string
  canReveal: boolean
  firstNamesInFilenames?: boolean
  autoDescribe?: boolean
  datePrefix?: string
  exifDatePrefix?: string
  exifLocation?: Coordinates
  mapsConfig?: MapsConfig
}

interface PhotoLocationPayload {
  found: boolean
  coordinates?: Coordinates
  geocodeAvailable?: boolean
  city?: {
    label: string
    ref?: string
    placeHref?: string
    saved: boolean
    source: 'geocode' | 'nearby'
  } | null
}

export interface MediaRenameResult {
  oldFile: string
  newFile: string
  frontmatter?: string | null
  docPath?: string
}

export interface MediaViewerItem extends AttachmentEntry {
  /** Optional unique key (defaults to `file`) when items span multiple documents. */
  id?: string
  /** Owning document notebook-relative path when items span multiple documents. */
  docPath?: string
  /** Owning document title shown in the `From` card in Details. */
  docTitle?: string
  /** Owning document link href for jumping straight to the entry. */
  docHref?: string
  /** Owning document date (`YYYY-MM-DD`). */
  docDate?: string
}

interface FaceRegion {
  regionId: string
  box: { x: number; y: number; w: number; h: number }
  score: number
  pendingAutoTag: boolean
  ignored?: boolean
  decision:
    | { kind: 'auto'; personName: string; personPath?: string; similarity: number; confirmedPhotos: number }
    | { kind: 'tentative'; personName: string; personPath?: string; similarity: number; confirmedPhotos: number }
    | { kind: 'unnamed'; similarity: number }
}

interface FaceStatusPayload {
  config: { faceRecognition: boolean; faceModel: 'buffalo_l' | 'auraface_v1' }
  model: { status: 'ready' | 'missing' | 'downloading' | 'unsupported'; approxMb: number; error?: string }
}

/**
 * Full-screen / modal in-page media viewer for document photos and videos.
 * - Updates browser tab title to `sky · <filename> · <document title>` while open.
 * - Provides Show in Finder / Explorer / Files (OS-specific, local host only) and Open original.
 * - Crops and rotates photos in place (`PhotoEditor`) and lists every version to put back (`PhotoHistory`).
 * - Supports captions (with Suggest caption), `rel` person tagging on photos & videos,
 *   and host-local ONNX face recognition with numbered face overlays.
 */
export function MediaViewer({
  docPath,
  documentTitle,
  items,
  activeFile,
  origin: originProp,
  resolved,
  onSelectFile,
  onClose,
  onNavigate,
  onUpdateMetadata,
  beforeRename,
  onRenamed,
  afterRename,
}: {
  docPath: string
  documentTitle: string
  items: readonly MediaViewerItem[]
  activeFile: string | null
  /** Distinguishes dragged document attachments from inline-only images and pulled-in message media. */
  origin?: AttachmentOrigin
  resolved: Record<string, Resolved | null>
  onSelectFile: (fileOrId: string) => void
  onClose: () => void
  /** Optional SPA navigator for links such as the cross-document `From` entry card. */
  onNavigate?: (href: string) => void
  onUpdateMetadata: (file: string, patch: { rel?: string[]; caption?: string }, targetDocPath?: string) => Promise<void>
  /** Flush any pending editor saves before the server rewrites the document on disk. */
  beforeRename?: () => Promise<void>
  /** Sync frontmatter, editor/doc view, and active viewer selection after a rename succeeds. */
  onRenamed?: (result: MediaRenameResult) => void
  /** Called once a rename or caption-update request finishes (whether it changed the file or not). */
  afterRename?: () => void
}) {
  const keyOf = (entry: MediaViewerItem) => entry.id ?? entry.file
  const index = activeFile ? items.findIndex((entry) => keyOf(entry) === activeFile) : -1
  const item = index >= 0 ? items[index]! : null
  const activeKey = item ? keyOf(item) : null
  const activeDocPath = item?.docPath ?? docPath
  const isPhoto = item ? isPhotoName(item.file) : false
  const isVideo = item ? isVideoName(item.file) : false
  const multiple = items.length > 1

  const [detailsOpen, setDetailsOpen] = useState(true)
  const [zoom, setZoom] = useState(1)
  const [mediaFailed, setMediaFailed] = useState(false)
  const [meta, setMeta] = useState<MediaMetaPayload | null>(null)
  const effectiveOrigin: AttachmentOrigin =
    meta?.origin ?? originProp ?? (isMessageDocumentPath(activeDocPath) ? 'message' : 'attached')
  const isMessageMedia = effectiveOrigin === 'message'
  const isInlineOnly = effectiveOrigin === 'inline'
  const canRename = !isMessageMedia && meta?.canRename !== false
  const allowAutoFace = effectiveOrigin === 'attached' && meta?.allowAutoFaceRecognition !== false
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const [undoRename, setUndoRename] = useState<{ from: string; to: string; restoreCaption?: string } | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [suggestingName, setSuggestingName] = useState(false)

  // Crop and rotate: the editor takes over the stage while `editing`; an edit's Undo belongs to its own notice.
  const [editing, setEditing] = useState(false)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editProblem, setEditProblem] = useState('')
  const [undoEdit, setUndoEdit] = useState<{ file: string; version: string; notice: string } | null>(null)
  // The photo's versions, newest first; none until Sky has edited it. `restoring` is the one being put back.
  const [versions, setVersions] = useState<PhotoVersion[]>([])
  const [restoring, setRestoring] = useState<string | null>(null)
  // An edited photo keeps its name; its revision makes the addresses below new so the picture reloads.
  useMediaRevisions()

  // Caption editing & suggestion state
  const [captionDraft, setCaptionDraft] = useState('')
  const [savingCaption, setSavingCaption] = useState(false)
  const [suggestingCaption, setSuggestingCaption] = useState(false)
  const [suggestedCaption, setSuggestedCaption] = useState<string | null>(null)

  // Manual `rel` person tagging state (photos & videos), paired with the query that produced the list.
  const [relQuery, setRelQuery] = useState('')
  const [relCompletion, setRelCompletion] = useState<{ query: string; items: Completion[] }>({ query: '', items: [] })
  const relOptions = relCompletion.items

  // EXIF GPS city lookup & tagging state (photos with EXIF coordinates)
  const [locationLoading, setLocationLoading] = useState(false)
  const [locationData, setLocationData] = useState<PhotoLocationPayload | null>(null)
  const [taggingLocation, setTaggingLocation] = useState(false)

  // Local face recognition state (photos only)
  const [faceStatus, setFaceStatus] = useState<FaceStatusPayload | null>(null)
  const [facesLoading, setFacesLoading] = useState(false)
  const [facesError, setFacesError] = useState('')
  const [regions, setRegions] = useState<FaceRegion[]>([])
  const [showIgnoredFaces, setShowIgnoredFaces] = useState(false)
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null)
  const [hoveredRegionId, setHoveredRegionId] = useState<string | null>(null)
  const [nearRegionId, setNearRegionId] = useState<string | null>(null)
  const [hoveredPerson, setHoveredPerson] = useState<PersonHoverTarget | null>(null)
  const [pickerRegionId, setPickerRegionId] = useState<string | null>(null)
  const [facePickerQuery, setFacePickerQuery] = useState('')
  const [facePickerCompletion, setFacePickerCompletion] = useState<{ query: string; items: Completion[] }>({
    query: '',
    items: [],
  })
  const facePickerOptions = facePickerCompletion.items
  const [downloadingModel, setDownloadingModel] = useState(false)

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const photoImgRef = useRef<HTMLImageElement | null>(null)
  const regionsRef = useRef<FaceRegion[]>([])
  regionsRef.current = regions
  const savedTitleRef = useRef<string | null>(null)
  const itemRef = useRef(item)
  itemRef.current = item
  const activeTargetRef = useRef({ key: activeKey, docPath: activeDocPath, file: item?.file ?? '' })
  activeTargetRef.current = { key: activeKey, docPath: activeDocPath, file: item?.file ?? '' }
  const savedCaptionRef = useRef(item?.caption ?? '')
  const metaRef = useRef(meta)
  metaRef.current = meta
  const justRenamedToRef = useRef<string | null>(null)
  const justRenamedFileRef = useRef<string | null>(null)
  const skipNextAnalyzeRef = useRef<string | null>(null)
  const analyzeSeqRef = useRef(0)
  const renameSeqRef = useRef(0)
  const describeSeqRef = useRef(0)
  const locationSeqRef = useRef(0)

  const baseNameOf = (filePath: string) => filePath.split('/').pop() ?? filePath

  // Keep browser tab title synced while open, restoring the document's latest title on close.
  useEffect(() => {
    const fileName = item?.file
    if (!fileName) {
      if (savedTitleRef.current !== null) {
        document.title = savedTitleRef.current
        savedTitleRef.current = null
      }
      return
    }
    const baseName = fileName.split('/').pop() ?? fileName
    if (savedTitleRef.current === null) savedTitleRef.current = document.title
    document.title = `sky · ${baseName} · ${documentTitle || 'Document'}`
    return () => {
      if (savedTitleRef.current !== null) {
        document.title = savedTitleRef.current
        savedTitleRef.current = null
      }
    }
  }, [item?.file, documentTitle])

  // Reset per-item UI state when switching files; stop any video playback and invalidate in-flight async updates.
  useEffect(() => {
    if (!activeKey && justRenamedToRef.current) return
    if (activeKey && justRenamedToRef.current === activeKey) {
      justRenamedToRef.current = null
      setMediaFailed(false)
      return
    }
    analyzeSeqRef.current += 1
    describeSeqRef.current += 1
    locationSeqRef.current += 1
    videoRef.current?.pause()
    setZoom(1)
    setMediaFailed(false)
    setNotice('')
    setProblem('')
    setUndoRename(null)
    setEditing(false)
    setEditProblem('')
    setUndoEdit(null)
    setVersions([])
    setRestoring(null)
    setRenaming(false)
    setRenameDraft(item?.file ? baseNameOf(item.file) : '')
    setSuggestedCaption(null)
    savedCaptionRef.current = item?.caption ?? ''
    setCaptionDraft(item?.caption ?? '')
    setRelQuery('')
    setRelCompletion({ query: '', items: [] })
    setLocationData(null)
    setLocationLoading(false)
    setRegions([])
    setShowIgnoredFaces(false)
    setFacesError('')
    setFacesLoading(false)
    setSelectedRegionId(null)
    setHoveredRegionId(null)
    setNearRegionId(null)
    setHoveredPerson(null)
    setPickerRegionId(null)
    setFacePickerQuery('')
    setFacePickerCompletion({ query: '', items: [] })
  }, [activeKey]) // eslint-disable-line react-hooks/exhaustive-deps -- reset on file switch only

  // Keep caption draft synced if saved caption updates externally and user hasn't diverged.
  useEffect(() => {
    if (!item) return
    const nextSaved = item.caption
    setCaptionDraft((cur) => (cur === savedCaptionRef.current ? nextSaved : cur))
    savedCaptionRef.current = nextSaved
  }, [item?.caption]) // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard navigation (← / →) when not typing inside an input/textarea or seeking a focused video.
  useEffect(() => {
    if (!item || !multiple || editing) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, video, [contenteditable="true"]')) return
      if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault()
        onSelectFile(keyOf(items[index - 1]!))
      } else if (event.key === 'ArrowRight' && index < items.length - 1) {
        event.preventDefault()
        onSelectFile(keyOf(items[index + 1]!))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editing, index, item, items, multiple, onSelectFile])

  // Fetch file metadata (dimensions/duration + OS-specific Show in Finder/Explorer/Files + capture GPS).
  useEffect(() => {
    const fileName = item?.file
    if (!fileName || !activeDocPath) return
    let alive = true
    if (justRenamedFileRef.current === fileName) {
      justRenamedFileRef.current = null
    } else {
      setMeta(null)
    }
    void fetch(attachmentMetaHref(activeDocPath, fileName))
      .then((r) => (r.ok ? (r.json() as Promise<MediaMetaPayload>) : null))
      .then((data) => {
        if (alive && data) setMeta(data)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [activeDocPath, item?.file])

  // When a photo or video carries GPS coordinates, translate lat/long into a city-level Sky Place suggestion.
  useEffect(() => {
    const fileName = item?.file
    if (!fileName || !activeDocPath || (!isPhoto && !isVideo) || !meta?.exifLocation) {
      setLocationData(null)
      setLocationLoading(false)
      return
    }
    let alive = true
    setLocationLoading(true)
    void fetch(attachmentLocationHref(activeDocPath, fileName), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ savePlace: false }),
    })
      .then((r) => (r.ok ? (r.json() as Promise<PhotoLocationPayload>) : null))
      .then((data) => {
        if (alive) setLocationData(data)
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLocationLoading(false)
      })
    return () => {
      alive = false
    }
  }, [activeDocPath, item?.file, isPhoto, isVideo, meta?.exifLocation?.latitude, meta?.exifLocation?.longitude])

  const loadVersions = useCallback(async (targetDoc: string, targetFile: string) => {
    try {
      const res = await fetch(attachmentHistoryHref(targetDoc, targetFile))
      const data = res.ok ? ((await res.json()) as { versions?: PhotoVersion[] }) : null
      if (activeTargetRef.current.docPath === targetDoc && activeTargetRef.current.file === targetFile) {
        setVersions(data?.versions ?? [])
      }
    } catch {
      // The list is an extra: the photo still shows without it.
    }
  }, [])

  useEffect(() => {
    const fileName = item?.file
    if (!fileName || !isPhoto || isMessageMedia) return
    void loadVersions(activeDocPath, fileName)
  }, [activeDocPath, item?.file, isPhoto, isMessageMedia, loadVersions])

  const performRename = useCallback(
    async (
      targetFile: string,
      payload: {
        newName?: string
        people?: string[]
        previousPeople?: string[]
        autoSuffix?: boolean
        updateCaption?: boolean
        renameFile?: boolean
        restoreCaption?: string
      },
      options: { noticePrefix?: string; allowUndo?: boolean } = {},
    ): Promise<MediaRenameResult | null> => {
      const targetDocPath = activeDocPath
      const originHasId = Boolean(itemRef.current?.id && itemRef.current?.docPath)
      const seq = ++renameSeqRef.current
      const isCurrentTarget = () =>
        renameSeqRef.current === seq &&
        activeTargetRef.current.docPath === targetDocPath &&
        activeTargetRef.current.file === targetFile
      setRenameBusy(true)
      setProblem('')
      try {
        await beforeRename?.()
        const res = await fetch(attachmentRenameHref(targetDocPath, targetFile), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean
          oldFile?: string
          newFile?: string
          unchanged?: boolean
          frontmatter?: string | null
          suggestedCaption?: string
          captionUpdated?: boolean
          previousCaption?: string
          message?: string
        }
        if (!res.ok) {
          if (isCurrentTarget()) setProblem(data.message ?? 'Could not rename this file.')
          return null
        }
        const stillHere = isCurrentTarget()
        if (stillHere) {
          if (data.captionUpdated) {
            setSuggestedCaption(null)
            const nextCaption =
              payload.restoreCaption !== undefined ? payload.restoreCaption : (data.suggestedCaption ?? '')
            if (payload.restoreCaption !== undefined || data.suggestedCaption) {
              savedCaptionRef.current = nextCaption
              setCaptionDraft(nextCaption)
            }
          } else if (
            data.suggestedCaption &&
            data.suggestedCaption.trim() !== (itemRef.current?.caption ?? '').trim()
          ) {
            setSuggestedCaption(data.suggestedCaption)
          }
        }
        if (data.unchanged || !data.newFile || data.newFile === targetFile) {
          if (stillHere) setRenaming(false)
          if (data.captionUpdated) {
            const updated: MediaRenameResult = {
              oldFile: targetFile,
              newFile: targetFile,
              frontmatter: data.frontmatter,
              docPath: targetDocPath,
            }
            if (stillHere) {
              setUndoRename(
                options.allowUndo === false
                  ? null
                  : { from: targetFile, to: targetFile, restoreCaption: data.previousCaption ?? '' },
              )
              setNotice(options.noticePrefix ? `${options.noticePrefix} · updated caption` : 'Updated caption')
            }
            onRenamed?.(updated)
            return updated
          }
          return null
        }
        const renamed: MediaRenameResult = {
          oldFile: data.oldFile ?? targetFile,
          newFile: data.newFile,
          frontmatter: data.frontmatter,
          docPath: targetDocPath,
        }
        const nextSelectionKey = originHasId && targetDocPath ? `${targetDocPath}::${renamed.newFile}` : renamed.newFile
        onRenamed?.(renamed)
        if (stillHere) {
          justRenamedToRef.current = nextSelectionKey
          justRenamedFileRef.current = renamed.newFile
          skipNextAnalyzeRef.current = nextSelectionKey
          setRenaming(false)
          setRenameDraft(baseNameOf(renamed.newFile))
          setUndoRename(
            options.allowUndo === false
              ? null
              : {
                  from: renamed.newFile,
                  to: renamed.oldFile,
                  ...(data.captionUpdated ? { restoreCaption: data.previousCaption ?? '' } : {}),
                },
          )
          const renamedBase = baseNameOf(renamed.newFile)
          const changeSummary = data.captionUpdated
            ? `renamed to ${renamedBase} & updated caption`
            : `renamed to ${renamedBase}`
          setNotice(
            options.noticePrefix
              ? `${options.noticePrefix} · ${changeSummary}`
              : changeSummary.charAt(0).toUpperCase() + changeSummary.slice(1),
          )
          onSelectFile(nextSelectionKey)
        }
        return renamed
      } catch {
        if (isCurrentTarget()) setProblem('Could not reach Sky to rename this file.')
        return null
      } finally {
        if (renameSeqRef.current === seq) setRenameBusy(false)
        afterRename?.()
      }
    },
    [activeDocPath, afterRename, beforeRename, onRenamed, onSelectFile],
  )

  const analyzeFaces = useCallback(
    async (file: string, recordAutoTags = false) => {
      const targetDocPath = activeDocPath
      const seq = ++analyzeSeqRef.current
      const isStillHere = () =>
        analyzeSeqRef.current === seq &&
        activeTargetRef.current.docPath === targetDocPath &&
        activeTargetRef.current.file === file
      setFacesLoading(true)
      setFacesError('')
      try {
        const res = await fetch(attachmentFaceAnalyzeHref(targetDocPath, file), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ recordAutoTags }),
        })
        const data = (await res.json().catch(() => ({}))) as {
          enabled?: boolean
          firstNamesInFilenames?: boolean
          regions?: FaceRegion[]
          unavailable?: string
          autoMatchedNames?: string[]
          message?: string
        }
        if (!isStillHere()) return
        if (!res.ok) {
          setFacesError(data.message ?? 'Could not check faces in this photo.')
          return
        }
        if (data.unavailable) {
          setFacesError(data.unavailable)
          setRegions([])
          return
        }
        const nextRegions = data.regions ?? []
        setRegions(nextRegions)
        const firstUnresolved = nextRegions.find(
          (r) => !r.ignored && !(r.decision.kind === 'auto' && !r.pendingAutoTag),
        )
        setSelectedRegionId(firstUnresolved?.regionId ?? null)
        // Auto-add high-confidence matches to plain `rel:` if not already listed.
        const current = itemRef.current
        if (
          data.autoMatchedNames &&
          data.autoMatchedNames.length > 0 &&
          current &&
          current.file === file &&
          activeTargetRef.current.docPath === targetDocPath
        ) {
          const prevRel = current.rel
          const merged = [...new Set([...prevRel, ...data.autoMatchedNames])]
          if (merged.length > prevRel.length) {
            await onUpdateMetadata(file, { rel: merged }, targetDocPath)
            if (!isStillHere()) return
            const shouldRename = Boolean(data.firstNamesInFilenames ?? metaRef.current?.firstNamesInFilenames)
            // Never silently overwrite an existing hand-written caption during passive auto-face matching;
            // only auto-populate caption when empty (otherwise surface suggestion pill).
            const shouldCaption = Boolean(metaRef.current?.autoDescribe && !current.caption.trim())
            if (shouldRename || shouldCaption) {
              await performRename(file, {
                people: merged,
                previousPeople: prevRel,
                autoSuffix: true,
                renameFile: shouldRename,
                updateCaption: shouldCaption,
              })
            }
          }
        }
      } catch {
        if (isStillHere()) setFacesError('Could not reach Sky to check faces.')
      } finally {
        if (analyzeSeqRef.current === seq) setFacesLoading(false)
      }
    },
    [activeDocPath, onUpdateMetadata, performRename],
  )

  // Load local face recognition status when viewing a document-attached photo (never auto-runs on pulled-in message or inline-only images).
  // Wait for `/media/meta` when `originProp` is omitted (e.g. PersonPhotos) so message/inline origin and `autoDescribe` are known first.
  const originResolved = originProp !== undefined || meta !== null
  useEffect(() => {
    if (!item || !isPhoto || isMessageMedia || !originResolved) return
    if (activeKey && skipNextAnalyzeRef.current === activeKey) {
      skipNextAnalyzeRef.current = null
      if (regionsRef.current.length > 0) return
    }
    let alive = true
    void fetch('/docs/_api/media/faces/status')
      .then((r) => (r.ok ? (r.json() as Promise<FaceStatusPayload>) : null))
      .then((status) => {
        if (!alive || !status) return
        setFaceStatus(status)
        if (allowAutoFace && status.config.faceRecognition && status.model.status === 'ready') {
          void analyzeFaces(item.file, true)
        }
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [activeKey, isPhoto, isMessageMedia, allowAutoFace, originResolved]) // eslint-disable-line react-hooks/exhaustive-deps

  // Debounced People completions for manual `rel` picker.
  useEffect(() => {
    const trimmed = relQuery.trim()
    if (!trimmed) {
      setRelCompletion({ query: '', items: [] })
      return
    }
    let alive = true
    const timer = window.setTimeout(() => {
      void fetchCompletions('people', trimmed).then((found) => {
        if (alive) setRelCompletion({ query: trimmed, items: found })
      })
    }, 90)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [relQuery])

  // Debounced People completions for face assignment picker.
  useEffect(() => {
    if (!pickerRegionId) {
      setFacePickerCompletion({ query: '', items: [] })
      return
    }
    const trimmed = facePickerQuery.trim()
    let alive = true
    const timer = window.setTimeout(() => {
      void fetchCompletions('people', trimmed).then((found) => {
        if (alive) setFacePickerCompletion({ query: trimmed, items: found })
      })
    }, 90)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [pickerRegionId, facePickerQuery])

  const revealInFileManager = async () => {
    if (!item) return
    setNotice('')
    setProblem('')
    try {
      const res = await fetch(attachmentRevealHref(activeDocPath, item.file), { method: 'POST' })
      const data = (await res.json().catch(() => ({}))) as { label?: string; message?: string }
      if (!res.ok) setProblem(data.message ?? 'Could not reveal file.')
      else setNotice(`Revealed ${item.file} (${data.label ?? meta?.revealLabel ?? 'Show in Finder'})`)
    } catch {
      setProblem('Could not reach Sky to reveal this file.')
    }
  }

  const saveCaption = async (nextText: string) => {
    if (!item) return
    const targetDoc = activeDocPath
    const targetFile = item.file
    setSavingCaption(true)
    setProblem('')
    try {
      await onUpdateMetadata(targetFile, { caption: nextText }, targetDoc)
      if (activeTargetRef.current.docPath === targetDoc && activeTargetRef.current.file === targetFile) {
        savedCaptionRef.current = nextText
        setNotice('Caption saved')
      }
    } catch (err) {
      if (activeTargetRef.current.docPath === targetDoc && activeTargetRef.current.file === targetFile) {
        setProblem(err instanceof Error ? err.message : 'Caption could not be saved.')
      }
    } finally {
      setSavingCaption(false)
    }
  }

  const requestCaptionSuggestion = async () => {
    if (!item || (!isPhoto && !isVideo)) return
    const targetDoc = activeDocPath
    const targetFile = item.file
    const seq = ++describeSeqRef.current
    const isStillHere = () =>
      describeSeqRef.current === seq &&
      activeTargetRef.current.docPath === targetDoc &&
      activeTargetRef.current.file === targetFile
    setSuggestingCaption(true)
    setProblem('')
    try {
      const res = await fetch(attachmentDescribeHref(targetDoc, targetFile), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: item.rel, datePrefix: metaRef.current?.datePrefix }),
      })
      const data = (await res.json().catch(() => ({}))) as { caption?: string; message?: string }
      if (!isStillHere()) return
      if (!res.ok || !data.caption) setProblem(data.message ?? 'Could not suggest a caption.')
      else setSuggestedCaption(data.caption)
    } catch {
      if (isStillHere()) setProblem('Could not reach Sky for a caption suggestion.')
    } finally {
      if (describeSeqRef.current === seq) setSuggestingCaption(false)
    }
  }

  const requestFilenameSuggestion = async () => {
    if (!item || (!isPhoto && !isVideo) || !canRename) return
    const targetDoc = activeDocPath
    const targetFile = item.file
    const currentCaption = item.caption
    const seq = ++describeSeqRef.current
    const isStillHere = () =>
      describeSeqRef.current === seq &&
      activeTargetRef.current.docPath === targetDoc &&
      activeTargetRef.current.file === targetFile
    setSuggestingName(true)
    setProblem('')
    try {
      const res = await fetch(attachmentDescribeHref(targetDoc, targetFile), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: item.rel, datePrefix: metaRef.current?.datePrefix }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        suggestedFilename?: string | null
        caption?: string
        unchanged?: boolean
        message?: string
      }
      if (!isStillHere()) return
      if (!res.ok || !data.suggestedFilename) {
        setProblem(data.message ?? 'Could not suggest a filename for this file.')
        return
      }
      const base = baseNameOf(data.suggestedFilename)
      setRenameDraft(base)
      setRenaming(true)
      if (data.unchanged) setNotice('Current filename already matches the suggestion.')
      if (data.caption && data.caption.trim() !== currentCaption.trim()) setSuggestedCaption(data.caption)
    } catch {
      if (isStillHere()) setProblem('Could not reach Sky for a filename suggestion.')
    } finally {
      if (describeSeqRef.current === seq) setSuggestingName(false)
    }
  }

  const addRelName = async (name: string) => {
    if (!item) return
    const clean = name.trim()
    if (!clean) return
    const targetDoc = activeDocPath
    const targetFile = item.file
    const prevRel = item.rel
    const next = [...new Set([...prevRel, clean])]
    setRelQuery('')
    setRelCompletion({ query: '', items: [] })
    setProblem('')
    try {
      await onUpdateMetadata(targetFile, { rel: next }, targetDoc)
      if (activeTargetRef.current.docPath !== targetDoc || activeTargetRef.current.file !== targetFile) return
      const isPersonTag = !clean.includes('/')
      const shouldRename = Boolean(metaRef.current?.firstNamesInFilenames)
      const shouldCaption = Boolean(metaRef.current?.autoDescribe)
      if (isPersonTag && (shouldRename || shouldCaption) && next.length > prevRel.length) {
        await performRename(targetFile, {
          people: next,
          previousPeople: prevRel,
          autoSuffix: true,
          renameFile: shouldRename,
          updateCaption: shouldCaption,
        })
      }
    } catch (err) {
      if (activeTargetRef.current.docPath === targetDoc && activeTargetRef.current.file === targetFile) {
        setProblem(err instanceof Error ? err.message : 'Could not update links.')
      }
    }
  }

  const removeRelName = async (name: string) => {
    if (!item) return
    const targetDoc = activeDocPath
    const targetFile = item.file
    setHoveredPerson((cur) => (cur?.raw === name ? null : cur))
    setProblem('')
    try {
      await onUpdateMetadata(targetFile, { rel: item.rel.filter((n) => n !== name) }, targetDoc)
    } catch (err) {
      if (activeTargetRef.current.docPath === targetDoc && activeTargetRef.current.file === targetFile) {
        setProblem(err instanceof Error ? err.message : 'Could not update links.')
      }
    }
  }

  const tagPhotoCity = async () => {
    if (!item || (!isPhoto && !isVideo) || isMessageMedia || !meta?.exifLocation) return
    const targetDoc = activeDocPath
    const targetFile = item.file
    const currentRel = item.rel
    const seq = ++locationSeqRef.current
    const isStillHere = () =>
      locationSeqRef.current === seq &&
      activeTargetRef.current.docPath === targetDoc &&
      activeTargetRef.current.file === targetFile
    setTaggingLocation(true)
    setProblem('')
    try {
      const res = await fetch(attachmentLocationHref(targetDoc, targetFile), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ savePlace: true }),
      })
      const data = (await res.json().catch(() => ({}))) as PhotoLocationPayload & { message?: string }
      if (!isStillHere()) return
      if (!res.ok) {
        setProblem(data.message ?? 'Could not save this place.')
        return
      }
      setLocationData(data)
      const ref = data.city?.ref
      if (!ref) {
        setProblem('Could not determine a city-level place for these coordinates.')
        return
      }
      const nextRel = [...new Set([...currentRel, ref])]
      await onUpdateMetadata(targetFile, { rel: nextRel }, targetDoc)
      if (isStillHere()) setNotice(`Tagged ${data.city?.label ?? ref}`)
    } catch {
      if (isStillHere()) setProblem('Could not reach Sky to tag this location.')
    } finally {
      if (locationSeqRef.current === seq) setTaggingLocation(false)
    }
  }

  const mapSpotPlaces = useMemo<PlaceSummary[]>(() => {
    if (!meta?.exifLocation || !item) return []
    const label = locationData?.city?.label || item.file
    return [
      {
        ...blankPlace(),
        id: item.file,
        ref: locationData?.city?.ref ?? 'photo-spot',
        name: label,
        kind: 'venue',
        category: 'visit',
        coordinates: meta.exifLocation,
        locationLabel: locationData?.city?.label ?? '',
        parentRef: '',
        archived: false,
        updated: '',
        connections: 0,
      },
    ]
  }, [item?.file, locationData?.city?.label, locationData?.city?.ref, meta?.exifLocation])

  const confirmFacePerson = async (region: FaceRegion, personName: string, personPath?: string) => {
    if (!item) return
    setProblem('')
    const targetDoc = activeDocPath
    const currentFile = item.file
    const prevRel = item.rel
    try {
      // Write plain `rel:` to YAML first so local learning only commits after document save succeeds.
      const nextRel = [...new Set([...prevRel, personName])]
      await onUpdateMetadata(currentFile, { rel: nextRel }, targetDoc)
      const res = await fetch('/docs/_api/media/faces/confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ regionId: region.regionId, personName, personPath }),
      })
      if (activeTargetRef.current.docPath !== targetDoc || activeTargetRef.current.file !== currentFile) return
      const confirmedOk = res.ok
      if (!confirmedOk) {
        const data = (await res.json().catch(() => ({}))) as { message?: string }
        setProblem(data.message ?? 'Saved tag, but local recognition could not learn from this region.')
      }
      setPickerRegionId(null)
      setSelectedRegionId((cur) => (cur === region.regionId ? null : cur))
      setHoveredRegionId((cur) => (cur === region.regionId ? null : cur))
      setRegions((prev) =>
        prev.map((r) =>
          r.regionId === region.regionId
            ? {
                ...r,
                pendingAutoTag: false,
                ignored: false,
                decision: {
                  kind: 'auto',
                  personName,
                  personPath,
                  similarity: 1,
                  confirmedPhotos: 2,
                },
              }
            : r,
        ),
      )
      const shouldRename = Boolean(metaRef.current?.firstNamesInFilenames)
      const shouldCaption = Boolean(metaRef.current?.autoDescribe)
      if (shouldRename || shouldCaption) {
        const renamed = await performRename(
          currentFile,
          {
            people: nextRel,
            previousPeople: prevRel,
            autoSuffix: true,
            renameFile: shouldRename,
            updateCaption: shouldCaption,
          },
          { noticePrefix: confirmedOk ? `Confirmed ${personName}` : undefined },
        )
        if (!renamed && confirmedOk) setNotice(`Confirmed ${personName}`)
      } else if (confirmedOk) {
        setNotice(`Confirmed ${personName}`)
      }
    } catch (err) {
      if (activeTargetRef.current.docPath === targetDoc && activeTargetRef.current.file === currentFile) {
        setProblem(err instanceof Error ? err.message : 'Could not confirm person.')
      }
    }
  }

  const rejectFace = async (region: FaceRegion, removeFromRel?: string) => {
    if (!item) return
    const targetDoc = activeDocPath
    const targetFile = item.file
    setProblem('')
    try {
      if (removeFromRel) {
        await onUpdateMetadata(targetFile, { rel: item.rel.filter((n) => n !== removeFromRel) }, targetDoc)
      }
      const personName = region.decision.kind === 'unnamed' ? undefined : region.decision.personName
      const personPath = region.decision.kind === 'unnamed' ? undefined : region.decision.personPath
      const res = await fetch('/docs/_api/media/faces/reject', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ regionId: region.regionId, personName, personPath }),
      })
      if (activeTargetRef.current.docPath !== targetDoc || activeTargetRef.current.file !== targetFile) return
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string }
        setProblem(data.message ?? 'Could not dismiss match.')
        return
      }
      setRegions((prev) =>
        prev.map((r) =>
          r.regionId === region.regionId
            ? { ...r, pendingAutoTag: false, decision: { kind: 'unnamed', similarity: 0 } }
            : r,
        ),
      )
      setNotice('Dismissed match')
    } catch (err) {
      if (activeTargetRef.current.docPath === targetDoc && activeTargetRef.current.file === targetFile) {
        setProblem(err instanceof Error ? err.message : 'Could not dismiss match.')
      }
    }
  }

  const setFaceIgnored = async (region: FaceRegion, ignored: boolean) => {
    setProblem('')
    try {
      const res = await fetch('/docs/_api/media/faces/ignore', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ regionId: region.regionId, ignored }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string }
        setProblem(data.message ?? 'Could not update ignored face.')
        return
      }
      if (ignored) {
        setPickerRegionId((cur) => (cur === region.regionId ? null : cur))
        setSelectedRegionId((cur) => (cur === region.regionId ? null : cur))
        setHoveredRegionId((cur) => (cur === region.regionId ? null : cur))
      }
      setRegions((prev) =>
        prev.map((r) =>
          r.regionId === region.regionId
            ? { ...r, ignored, pendingAutoTag: false, decision: { kind: 'unnamed', similarity: 0 } }
            : r,
        ),
      )
      setNotice(ignored ? 'Ignored face' : 'Restored face')
    } catch {
      setProblem('Could not reach Sky to update ignored face.')
    }
  }

  const enableLocalRecognition = async () => {
    setProblem('')
    try {
      const res = await fetch('/settings/_api/set', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'photos.faceRecognition', value: 'true' }),
      })
      if (!res.ok) throw new Error('Could not enable local recognition.')
      const status = (await (await fetch('/docs/_api/media/faces/status')).json()) as FaceStatusPayload
      setFaceStatus(status)
      if (status.model.status === 'ready' && item) {
        void analyzeFaces(item.file, true)
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not enable local recognition.')
    }
  }

  const downloadModel = async () => {
    setDownloadingModel(true)
    setProblem('')
    try {
      const res = await fetch('/docs/_api/media/faces/download', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelId: faceStatus?.config.faceModel ?? 'buffalo_l' }),
      })
      const data = (await res.json().catch(() => ({}))) as { message?: string }
      if (!res.ok) throw new Error(data.message ?? 'Download failed.')
      const status = (await (await fetch('/docs/_api/media/faces/status')).json()) as FaceStatusPayload
      setFaceStatus(status)
      setNotice('Face recognition model ready')
      const current = itemRef.current
      if (current && isPhotoName(current.file)) void analyzeFaces(current.file, true)
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not download face recognition model.')
    } finally {
      setDownloadingModel(false)
    }
  }

  const startEditing = () => {
    if (!meta) return
    if (!meta.canEdit) {
      setProblem(meta.editBlocked ?? 'This photo can’t be cropped or rotated here.')
      setDetailsOpen(true)
      return
    }
    setEditProblem('')
    setEditing(true)
  }

  const cancelEditing = () => {
    if (savingEdit) return
    setEditing(false)
    setEditProblem('')
  }

  /** The picture changed in place: face boxes describe the old one, so drop them and look again where that is automatic. */
  const afterPictureChanged = (file: string, size: { width?: number; height?: number }) => {
    setZoom(1)
    setMediaFailed(false)
    setMeta((cur) => (cur && size.width && size.height ? { ...cur, width: size.width, height: size.height } : cur))
    analyzeSeqRef.current += 1
    setRegions([])
    setSelectedRegionId(null)
    setHoveredRegionId(null)
    setNearRegionId(null)
    setPickerRegionId(null)
    setFacesLoading(false)
    setFacesError('')
    if (allowAutoFace && faceStatus?.config.faceRecognition && faceStatus.model.status === 'ready') {
      void analyzeFaces(file, true)
    }
  }

  const saveEdit = async (edit: PhotoEdit) => {
    if (!item) return
    const targetDoc = activeDocPath
    const targetFile = item.file
    const isStillHere = () =>
      activeTargetRef.current.docPath === targetDoc && activeTargetRef.current.file === targetFile
    setSavingEdit(true)
    setEditProblem('')
    try {
      const res = await fetch(attachmentEditHref(targetDoc, targetFile), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(edit),
      })
      const data = (await res.json().catch(() => ({}))) as {
        width?: number
        height?: number
        previous?: string
        message?: string
      }
      if (!res.ok) {
        if (isStillHere()) setEditProblem(data.message ?? 'Your changes could not be saved. The photo is unchanged.')
        return
      }
      bumpMediaRevision(targetDoc, targetFile)
      if (!isStillHere()) return
      const saved = 'Saved.'
      setEditing(false)
      setProblem('')
      setUndoRename(null)
      setUndoEdit(data.previous ? { file: targetFile, version: data.previous, notice: saved } : null)
      setNotice(saved)
      setDetailsOpen(true)
      afterPictureChanged(targetFile, data)
      void loadVersions(targetDoc, targetFile)
    } catch {
      if (isStillHere()) setEditProblem('Could not reach Sky to save your changes. The photo is unchanged.')
    } finally {
      setSavingEdit(false)
    }
  }

  /** Put a version back in the photo's place: from the History list, or as the Undo of what was just done. */
  const restoreVersion = async (version: string, undoing: boolean) => {
    if (!item) return
    const targetDoc = activeDocPath
    const targetFile = item.file
    const isStillHere = () =>
      activeTargetRef.current.docPath === targetDoc && activeTargetRef.current.file === targetFile
    setRestoring(version)
    setProblem('')
    try {
      const res = await fetch(attachmentRestoreHref(targetDoc, targetFile), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ version }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        width?: number
        height?: number
        previous?: string
        message?: string
      }
      if (!res.ok) {
        if (isStillHere()) {
          setUndoEdit(null)
          setNotice('')
          setProblem(data.message ?? 'That version could not be put back. The photo is unchanged.')
        }
        return
      }
      bumpMediaRevision(targetDoc, targetFile)
      if (!isStillHere()) return
      const done = undoing ? 'Undone.' : 'Restored.'
      setUndoRename(null)
      // A restore can be undone by going back to what the photo was; an undo is already that.
      setUndoEdit(
        !undoing && data.previous && data.previous !== version
          ? { file: targetFile, version: data.previous, notice: done }
          : null,
      )
      setNotice(done)
      afterPictureChanged(targetFile, data)
      void loadVersions(targetDoc, targetFile)
    } catch {
      if (isStillHere()) setProblem('Could not reach Sky to put that version back.')
    } finally {
      setRestoring(null)
    }
  }

  const revealHistory = async () => {
    if (!item) return
    setProblem('')
    try {
      const res = await fetch(attachmentHistoryRevealHref(activeDocPath, item.file), { method: 'POST' })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string }
        setProblem(data.message ?? 'Could not show the earlier versions.')
      }
    } catch {
      setProblem('Could not reach Sky to show the earlier versions.')
    }
  }

  const revealLabel = meta?.revealLabel ?? 'Show in Finder'
  const fileHref = item ? attachmentFileHref(activeDocPath, item.file) : ''
  const displaySrc = item ? attachmentDisplayHref(activeDocPath, item.file) : ''
  const posterSrc = item && isVideo ? attachmentThumbHref(activeDocPath, item.file, 960) : undefined
  const visibleRegions = regions.filter((r) => !r.ignored)
  const ignoredRegions = regions.filter((r) => r.ignored)
  const overlayRegions = showIgnoredFaces ? [...visibleRegions, ...ignoredRegions] : visibleRegions
  const activeRegionId = hoveredRegionId ?? nearRegionId
  const activeRegion = activeRegionId ? (overlayRegions.find((r) => r.regionId === activeRegionId) ?? null) : null
  const suggestedPersonName =
    !isMessageMedia && !isInlineOnly && item && item.rel.length > 0
      ? suggestPersonFilename(item.file, item.rel, meta?.datePrefix)
      : null

  return (
    <Modal
      opened={item !== null}
      onClose={editing ? cancelEditing : onClose}
      closeOnClickOutside={!editing}
      withCloseButton={false}
      size="auto"
      centered
      className="sky-media-viewer-modal"
      aria-label={item ? item.file : 'Media viewer'}
    >
      {item ? (
        <>
          <header className="sky-mv-head">
            <div className="sky-mv-title-wrap">
              <span className="sky-mv-title" title={item.file}>
                {item.file.split('/').pop() ?? item.file}
              </span>
              {multiple ? (
                <span className="sky-mv-pos">
                  {index + 1} of {items.length}
                </span>
              ) : null}
            </div>
            {/* Out of sight and out of reach while editing, but still holding the header's height. */}
            <div className="sky-mv-head-actions" data-editing={editing ? 'true' : undefined}>
              {isPhoto ? (
                <span className="sky-mv-zoom">
                  <Button
                    size="xs"
                    disabled={zoom <= 1}
                    onClick={() => setZoom((z) => Math.max(1, +(z - 0.35).toFixed(2)))}
                  >
                    −
                  </Button>
                  <span className="sky-mv-zoom-pct">{Math.round(zoom * 100)}%</span>
                  <Button
                    size="xs"
                    disabled={zoom >= 2.75}
                    onClick={() => setZoom((z) => Math.min(2.75, +(z + 0.35).toFixed(2)))}
                  >
                    +
                  </Button>
                  {zoom !== 1 ? (
                    <Button size="xs" onClick={() => setZoom(1)}>
                      Reset
                    </Button>
                  ) : null}
                </span>
              ) : null}
              {isPhoto && !isMessageMedia && meta && !mediaFailed ? (
                <Button size="sm" aria-label="Edit photo" onClick={startEditing}>
                  Edit
                </Button>
              ) : null}
              {meta?.canReveal ? (
                <Button size="sm" className="sky-mv-head-desktop-only" onClick={() => void revealInFileManager()}>
                  {revealLabel}
                </Button>
              ) : null}
              <Button
                component="a"
                variant="primary-quiet"
                size="sm"
                className="sky-mv-head-desktop-only"
                href={fileHref}
                target="_blank"
                rel="noreferrer"
              >
                Open original
              </Button>
              <Button
                size="sm"
                variant={detailsOpen ? 'primary-quiet' : 'secondary'}
                onClick={() => setDetailsOpen((v) => !v)}
              >
                Details
              </Button>
              <ActionIcon size="lg" aria-label="Close" onClick={onClose}>
                ✕
              </ActionIcon>
            </div>
          </header>

          <div className="sky-mv-body">
            <div className="sky-mv-stage-col">
              {editing ? (
                <PhotoEditor
                  key={displaySrc}
                  src={displaySrc}
                  alt={item.caption || item.file}
                  saving={savingEdit}
                  problem={editProblem}
                  onCancel={cancelEditing}
                  onSave={(edit) => void saveEdit(edit)}
                />
              ) : (
                <>
                  <div
                    className="sky-mv-stage"
                    onMouseMove={(event) => {
                      if (!isPhoto || overlayRegions.length === 0) return
                      const img = photoImgRef.current
                      if (!img) return
                      const nearest = findNearestFaceRegion(
                        { x: event.clientX, y: event.clientY },
                        img.getBoundingClientRect(),
                        overlayRegions,
                      )
                      setNearRegionId((cur) => (cur === nearest ? cur : nearest))
                    }}
                    onMouseLeave={() => {
                      setNearRegionId(null)
                      setHoveredRegionId(null)
                    }}
                  >
                    {mediaFailed ? (
                      <div className="sky-mv-error" role="status">
                        <p>{item.file} could not be displayed in this browser. Open the original file to inspect it.</p>
                        <Button
                          component="a"
                          variant="primary-quiet"
                          size="sm"
                          href={fileHref}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open original
                        </Button>
                      </div>
                    ) : isVideo ? (
                      <video
                        key={fileHref}
                        ref={videoRef}
                        className="sky-mv-video"
                        controls
                        preload="metadata"
                        poster={posterSrc}
                        src={fileHref}
                        onError={() => setMediaFailed(true)}
                      />
                    ) : (
                      <div className="sky-mv-media-wrap" style={{ transform: `scale(${zoom})` }}>
                        <img
                          key={displaySrc}
                          ref={photoImgRef}
                          src={displaySrc}
                          alt={item.caption || item.file}
                          onError={() => setMediaFailed(true)}
                        />
                        {overlayRegions.map((region, idx) => {
                          const label = region.ignored
                            ? 'Ignored'
                            : region.decision.kind === 'auto'
                              ? region.decision.personName
                              : region.decision.kind === 'tentative'
                                ? `${region.decision.personName}?`
                                : 'Unnamed'
                          const isConfirmed = Boolean(
                            region.ignored || (region.decision.kind === 'auto' && !region.pendingAutoTag),
                          )
                          const matchesHoveredPerson = regionMatchesPerson(region.decision, hoveredPerson)
                          const isNearOrHovered =
                            hoveredRegionId === region.regionId || nearRegionId === region.regionId
                          const isSelected = selectedRegionId === region.regionId
                          const isRevealed =
                            !isConfirmed ||
                            isNearOrHovered ||
                            isSelected ||
                            pickerRegionId === region.regionId ||
                            matchesHoveredPerson
                          return (
                            <button
                              key={region.regionId}
                              type="button"
                              className="sky-mv-face-box"
                              data-kind={region.decision.kind}
                              data-confirmed={isConfirmed ? 'true' : undefined}
                              data-revealed={isRevealed ? 'true' : undefined}
                              data-pill-pos={region.box.y + region.box.h > 0.85 ? 'above' : undefined}
                              data-selected={isNearOrHovered || matchesHoveredPerson || isSelected ? 'true' : undefined}
                              style={{
                                left: `${region.box.x * 100}%`,
                                top: `${region.box.y * 100}%`,
                                width: `${region.box.w * 100}%`,
                                height: `${region.box.h * 100}%`,
                              }}
                              aria-label={`Face ${idx + 1}: ${label}`}
                              onMouseEnter={() => setHoveredRegionId(region.regionId)}
                              onMouseLeave={() => setHoveredRegionId((cur) => (cur === region.regionId ? null : cur))}
                              onClick={() => {
                                setSelectedRegionId(region.regionId)
                                setDetailsOpen(true)
                              }}
                            >
                              <span className="sky-mv-face-pill">
                                <span className="sky-mv-face-num">{idx + 1}</span>
                                <span>{label}</span>
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  <footer className="sky-mv-foot">
                    <div className="sky-mv-foot-caption">{item.caption || ''}</div>
                    {multiple ? (
                      <div className="sky-mv-nav">
                        <Button size="sm" disabled={index <= 0} onClick={() => onSelectFile(keyOf(items[index - 1]!))}>
                          Previous
                        </Button>
                        <Button
                          size="sm"
                          disabled={index >= items.length - 1}
                          onClick={() => onSelectFile(keyOf(items[index + 1]!))}
                        >
                          Next
                        </Button>
                      </div>
                    ) : null}
                  </footer>
                </>
              )}
            </div>

            {detailsOpen && !editing ? (
              <aside className="sky-mv-details" aria-label="Details">
                {notice ? (
                  <p className="sky-mv-status" role="status">
                    <span>{notice}</span>
                    {undoRename && undoRename.from === item.file ? (
                      <Button
                        size="compact-xs"
                        variant="primary-quiet"
                        loading={renameBusy}
                        onClick={() =>
                          void performRename(
                            undoRename.from,
                            {
                              newName: baseNameOf(undoRename.to),
                              autoSuffix: false,
                              ...(undoRename.restoreCaption !== undefined
                                ? { restoreCaption: undoRename.restoreCaption }
                                : {}),
                            },
                            { allowUndo: false },
                          )
                        }
                      >
                        Undo
                      </Button>
                    ) : null}
                    {undoEdit && undoEdit.file === item.file && undoEdit.notice === notice ? (
                      <Button
                        size="compact-xs"
                        variant="primary-quiet"
                        loading={restoring === undoEdit.version}
                        onClick={() => void restoreVersion(undoEdit.version, true)}
                      >
                        Undo
                      </Button>
                    ) : null}
                  </p>
                ) : null}
                {problem ? (
                  <p className="sky-mv-problem" role="alert">
                    {problem}
                  </p>
                ) : null}

                {item.docTitle && item.docHref ? (
                  <section className="sky-mv-sec">
                    <div className="sky-mv-sec-h">
                      <span>From</span>
                      <a
                        className="sky-mv-sec-link"
                        href={item.docHref}
                        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                          if (!onNavigate) return
                          inPlace(event, () => {
                            onClose()
                            onNavigate(item.docHref!)
                          })
                        }}
                      >
                        Open entry ↗
                      </a>
                    </div>
                    <a
                      className="sky-mv-source-card"
                      href={item.docHref}
                      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                        if (!onNavigate) return
                        inPlace(event, () => {
                          onClose()
                          onNavigate(item.docHref!)
                        })
                      }}
                    >
                      <span className="sky-mv-source-title">
                        <span>{item.docTitle}</span>
                        <span aria-hidden="true">↗</span>
                      </span>
                      {item.docDate ? <span className="sky-mv-source-meta">{item.docDate}</span> : null}
                    </a>
                  </section>
                ) : null}

                <section className="sky-mv-sec">
                  <div className="sky-mv-sec-h">
                    <span>File</span>
                    {canRename && !renaming ? (
                      <span style={{ display: 'inline-flex', gap: 4 }}>
                        {isPhoto || isVideo ? (
                          <Button
                            size="compact-xs"
                            variant="primary-quiet"
                            loading={suggestingName}
                            onClick={() => void requestFilenameSuggestion()}
                          >
                            Suggest name
                          </Button>
                        ) : null}
                        <Button
                          size="compact-xs"
                          variant="primary-quiet"
                          onClick={() => {
                            const base = item.file.split('/').pop() ?? item.file
                            setRenameDraft(base)
                            setRenaming(true)
                          }}
                        >
                          Rename
                        </Button>
                      </span>
                    ) : null}
                  </div>
                  {isMessageMedia ? (
                    <p className="sky-mv-note" data-origin="message">
                      Pulled in from a message. Original filename and archive links are kept intact.
                    </p>
                  ) : isInlineOnly ? (
                    <p className="sky-mv-note" data-origin="inline">
                      Embedded inline in this document (not listed in Files).
                    </p>
                  ) : null}
                  {renaming ? (
                    <div className="sky-mv-rename-form">
                      <TextInput
                        size="xs"
                        aria-label="New filename"
                        value={renameDraft}
                        onChange={(event) => setRenameDraft(event.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && renameDraft.trim()) {
                            event.preventDefault()
                            void performRename(item.file, { newName: renameDraft.trim(), autoSuffix: false })
                          } else if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            setRenaming(false)
                          }
                        }}
                      />
                      <div className="sky-mv-face-actions">
                        <Button
                          size="xs"
                          variant="primary"
                          loading={renameBusy}
                          disabled={!renameDraft.trim()}
                          onClick={() =>
                            void performRename(item.file, { newName: renameDraft.trim(), autoSuffix: false })
                          }
                        >
                          Save name
                        </Button>
                        <Button size="xs" onClick={() => setRenaming(false)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="sky-mv-filename">{item.file}</div>
                  )}
                  {!renaming && suggestedPersonName ? (
                    <div className="sky-mv-rename-suggest">
                      <span>Suggested name with tagged people:</span>
                      <code>{suggestedPersonName}</code>
                      <div>
                        <Button
                          size="xs"
                          loading={renameBusy}
                          onClick={() =>
                            void performRename(item.file, { newName: suggestedPersonName, autoSuffix: true })
                          }
                        >
                          Rename file
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  {meta?.width && meta?.height ? (
                    <p className="sky-mv-meta-line">
                      {meta.width} × {meta.height}
                      {meta.exifDatePrefix
                        ? ` · Taken ${meta.exifDatePrefix.replace('_', ' ').replace(/-(\d{2})$/, ':$1')}`
                        : ''}
                    </p>
                  ) : meta?.durationSeconds != null ? (
                    <p className="sky-mv-meta-line">
                      Duration · {formatDuration(meta.durationSeconds)}
                      {meta.exifDatePrefix
                        ? ` · Taken ${meta.exifDatePrefix.replace('_', ' ').replace(/-(\d{2})$/, ':$1')}`
                        : ''}
                    </p>
                  ) : meta?.exifDatePrefix ? (
                    <p className="sky-mv-meta-line">
                      Taken {meta.exifDatePrefix.replace('_', ' ').replace(/-(\d{2})$/, ':$1')}
                    </p>
                  ) : null}
                  <div className="sky-mv-file-actions">
                    {meta?.canReveal ? (
                      <Button size="xs" onClick={() => void revealInFileManager()}>
                        {revealLabel}
                      </Button>
                    ) : null}
                    <Button
                      component="a"
                      size="xs"
                      variant="primary-quiet"
                      href={fileHref}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open original
                    </Button>
                  </div>
                </section>

                {versions.length > 0 && !isMessageMedia ? (
                  <PhotoHistory
                    docPath={activeDocPath}
                    file={item.file}
                    versions={versions}
                    restoring={restoring}
                    revealLabel={revealLabel}
                    onRestore={(version) => void restoreVersion(version.id, false)}
                    onReveal={meta?.canReveal ? () => void revealHistory() : undefined}
                  />
                ) : null}

                {!isMessageMedia ? (
                  <>
                    <section className="sky-mv-sec">
                      <div className="sky-mv-sec-h">
                        <span>Caption</span>
                        {isPhoto || isVideo ? (
                          <Button
                            size="compact-xs"
                            variant="primary-quiet"
                            loading={suggestingCaption}
                            onClick={() => void requestCaptionSuggestion()}
                          >
                            Suggest caption
                          </Button>
                        ) : null}
                      </div>
                      <Textarea
                        size="sm"
                        autosize
                        minRows={2}
                        placeholder="Add a caption for this entry…"
                        value={captionDraft}
                        onChange={(event) => setCaptionDraft(event.currentTarget.value)}
                      />
                      {captionDraft.trim() !== item.caption.trim() ? (
                        <div>
                          <Button
                            size="xs"
                            variant="primary"
                            loading={savingCaption}
                            onClick={() => void saveCaption(captionDraft)}
                          >
                            Save caption
                          </Button>
                        </div>
                      ) : null}
                      {suggestedCaption ? (
                        <div className="sky-mv-suggest">
                          <span className="sky-mv-note">Suggested caption (not saved until you accept)</span>
                          <span>“{suggestedCaption}”</span>
                          <div className="sky-mv-face-actions">
                            <Button
                              size="xs"
                              variant="primary"
                              onClick={() => {
                                const next = suggestedCaption
                                setCaptionDraft(next)
                                setSuggestedCaption(null)
                                void saveCaption(next)
                              }}
                            >
                              Use caption
                            </Button>
                            <Button size="xs" onClick={() => setSuggestedCaption(null)}>
                              Dismiss
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </section>

                    <section className="sky-mv-sec">
                      <div className="sky-mv-sec-h">
                        <span>People &amp; Links</span>
                      </div>
                      {item.rel.length > 0 ? (
                        <div className="sky-mv-rel-list">
                          {item.rel.map((name) => {
                            const hit = resolved[name]
                            const isPlaceRef = /^places\//i.test(name)
                            const chipHref = isPlaceRef ? placeHref(name) : hit ? hrefOf(hit.path) : null
                            const chipLabel =
                              hit?.label ??
                              (locationData?.city?.ref?.toLowerCase() === name.toLowerCase()
                                ? locationData.city.label
                                : name)
                            const personTarget: PersonHoverTarget = {
                              raw: name,
                              label: chipLabel,
                              path: hit?.path ?? null,
                            }
                            const hasFace =
                              !isPlaceRef && overlayRegions.some((r) => regionMatchesPerson(r.decision, personTarget))
                            const isActiveChip =
                              hasFace &&
                              (hoveredPerson?.raw === name ||
                                (activeRegion !== null && regionMatchesPerson(activeRegion.decision, personTarget)))
                            return (
                              <span
                                key={name}
                                className="sky-mv-rel-chip"
                                data-has-face={hasFace ? 'true' : undefined}
                                data-active={isActiveChip ? 'true' : undefined}
                                onMouseEnter={() => {
                                  if (!isPlaceRef) setHoveredPerson(personTarget)
                                }}
                                onMouseLeave={() => setHoveredPerson((cur) => (cur?.raw === name ? null : cur))}
                                onFocus={() => {
                                  if (!isPlaceRef) setHoveredPerson(personTarget)
                                }}
                                onBlur={() => setHoveredPerson((cur) => (cur?.raw === name ? null : cur))}
                              >
                                {chipHref ? (
                                  <a
                                    href={chipHref}
                                    onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                                      if (!onNavigate) return
                                      inPlace(event, () => {
                                        onClose()
                                        onNavigate(chipHref)
                                      })
                                    }}
                                  >
                                    {chipLabel}
                                  </a>
                                ) : (
                                  <span>{chipLabel}</span>
                                )}
                                <button
                                  type="button"
                                  className="sky-mv-rel-remove"
                                  aria-label={`Remove ${chipLabel}`}
                                  onClick={() => void removeRelName(name)}
                                >
                                  ×
                                </button>
                              </span>
                            )
                          })}
                        </div>
                      ) : (
                        <p className="sky-mv-note">No one tagged yet.</p>
                      )}

                      <TextInput
                        size="xs"
                        placeholder="Tag a person…"
                        value={relQuery}
                        onChange={(event) => setRelQuery(event.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && relQuery.trim()) {
                            event.preventDefault()
                            const trimmed = relQuery.trim()
                            const fresh = relCompletion.query === trimmed ? relCompletion.items[0] : undefined
                            void addRelName(fresh ? fresh.value : trimmed)
                          }
                        }}
                      />
                      {relOptions.length > 0 ? (
                        <div className="sky-mv-picker-list">
                          {relOptions.slice(0, 6).map((opt) => (
                            <button
                              key={opt.path ?? opt.value}
                              type="button"
                              className="sky-mv-picker-opt"
                              onClick={() => void addRelName(opt.value)}
                            >
                              <span>{opt.label ?? opt.value}</span>
                              {opt.hint ? <span className="sky-mv-picker-hint">{opt.hint}</span> : null}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </section>

                    {meta?.exifLocation ? (
                      <section className="sky-mv-sec" data-section="location">
                        <div className="sky-mv-sec-h">
                          <span>Location</span>
                          {locationData?.city?.placeHref ? (
                            <a
                              className="sky-mv-sec-link"
                              href={locationData.city.placeHref}
                              onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                                if (!onNavigate || !locationData.city?.placeHref) return
                                inPlace(event, () => {
                                  onClose()
                                  onNavigate(locationData.city!.placeHref!)
                                })
                              }}
                            >
                              Open in Places
                            </a>
                          ) : null}
                        </div>
                        {meta.mapsConfig?.browserKey && mapSpotPlaces.length > 0 ? (
                          <div className="sky-mv-map">
                            <PlacesMap
                              places={mapSpotPlaces}
                              config={meta.mapsConfig}
                              mini
                              navigate={(href) => {
                                if (onNavigate) {
                                  onClose()
                                  onNavigate(href)
                                } else {
                                  window.location.assign(href)
                                }
                              }}
                              onSetup={() => {
                                if (onNavigate) {
                                  onClose()
                                  onNavigate('/places')
                                } else {
                                  window.location.assign('/places')
                                }
                              }}
                            />
                          </div>
                        ) : null}
                        <div className="sky-mv-location-meta">
                          {locationLoading ? (
                            <span className="sky-mv-note">Looking up city…</span>
                          ) : locationData?.city ? (
                            <div className="sky-mv-location-city">
                              {locationData.city.placeHref ? (
                                <a
                                  href={locationData.city.placeHref}
                                  onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                                    if (!onNavigate || !locationData.city?.placeHref) return
                                    inPlace(event, () => {
                                      onClose()
                                      onNavigate(locationData.city!.placeHref!)
                                    })
                                  }}
                                >
                                  {locationData.city.label}
                                </a>
                              ) : (
                                <strong>{locationData.city.label}</strong>
                              )}
                              {!isMessageMedia ? (
                                locationData.city.ref &&
                                item.rel.some((r) => r.toLowerCase() === locationData.city!.ref!.toLowerCase()) ? (
                                  <span className="sky-mv-face-badge">Tagged</span>
                                ) : (
                                  <Button
                                    size="compact-xs"
                                    variant="primary-quiet"
                                    loading={taggingLocation}
                                    onClick={() => void tagPhotoCity()}
                                  >
                                    Tag {locationData.city.label}
                                  </Button>
                                )
                              ) : null}
                            </div>
                          ) : null}
                          {(() => {
                            const { latitude, longitude } = meta.exifLocation
                            const exactCoord = `${latitude},${longitude}`
                            const googleExactHref = placeMapHref({
                              googleMapsUrl: '',
                              googlePlaceId: '',
                              coordinates: meta.exifLocation,
                              name: '',
                              address: '',
                            })
                            const isAppleDevice =
                              typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent)
                            const appleExactHref = isAppleDevice
                              ? `maps://?ll=${exactCoord}&q=${exactCoord}`
                              : `https://maps.apple.com/?ll=${exactCoord}&q=${exactCoord}`
                            return (
                              <>
                                <div className="sky-mv-coords-row">
                                  <a
                                    className="sky-mv-coords"
                                    href={googleExactHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Open exact coordinates in Google Maps"
                                  >
                                    {latitude.toFixed(5)}, {longitude.toFixed(5)}
                                  </a>
                                  <span className="sky-mv-map-icons">
                                    <a
                                      className="sky-mv-map-icon"
                                      href={appleExactHref}
                                      {...(isAppleDevice ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
                                      aria-label="Apple Maps"
                                      title="Open in Apple Maps"
                                    >
                                      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                                        <rect x="2" y="2" width="20" height="20" rx="5" fill="#7ED321" />
                                        <path d="M2 15.5 22 9.5v7.5a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5Z" fill="#F5E6A8" />
                                        <path d="M2 14 22 8" stroke="#FFFFFF" strokeWidth="2.4" />
                                        <path d="M12 2v20" stroke="#F5A623" strokeWidth="2.4" />
                                        <circle
                                          cx="12"
                                          cy="12"
                                          r="4.4"
                                          fill="#007AFF"
                                          stroke="#FFFFFF"
                                          strokeWidth="1.4"
                                        />
                                        <path d="M12 9.2 14.1 14 12 12.9 9.9 14Z" fill="#FFFFFF" />
                                      </svg>
                                    </a>
                                    <a
                                      className="sky-mv-map-icon"
                                      href={googleExactHref}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      aria-label="Google Maps"
                                      title="Open in Google Maps"
                                    >
                                      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                                        <path
                                          d="M12 2.5A6.75 6.75 0 0 0 5.25 9.25c0 4.88 5.9 11.4 6.15 11.67a.8.8 0 0 0 1.2 0c.25-.27 6.15-6.79 6.15-11.67A6.75 6.75 0 0 0 12 2.5Z"
                                          fill="#34A853"
                                        />
                                        <path d="M12 2.5A6.75 6.75 0 0 0 5.65 11.6L12 9.25V2.5Z" fill="#EA4335" />
                                        <path d="M12 2.5v6.75l6.35-2.35A6.75 6.75 0 0 0 12 2.5Z" fill="#4285F4" />
                                        <path
                                          d="M5.65 11.6A17.8 17.8 0 0 0 9.4 18.2l5.7-6.9-3.1-2.05-6.35 2.35Z"
                                          fill="#FBBC05"
                                        />
                                        <circle cx="12" cy="9.25" r="2.7" fill="#FFFFFF" />
                                      </svg>
                                    </a>
                                  </span>
                                </div>
                                {!meta.mapsConfig?.browserKey && meta.mapsConfig?.configurable ? (
                                  <div className="sky-mv-map-links">
                                    <a
                                      href="/places"
                                      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                                        if (!onNavigate) return
                                        inPlace(event, () => {
                                          onClose()
                                          onNavigate('/places')
                                        })
                                      }}
                                    >
                                      Connect map
                                    </a>
                                  </div>
                                ) : null}
                              </>
                            )
                          })()}
                        </div>
                      </section>
                    ) : null}

                    {!isMessageMedia && isPhoto ? (
                      <section className="sky-mv-sec">
                        <div className="sky-mv-sec-h">
                          <span>Face Recognition</span>
                          {faceStatus?.config.faceRecognition && faceStatus.model.status === 'ready' ? (
                            <Button
                              size="compact-xs"
                              variant="primary-quiet"
                              loading={facesLoading}
                              onClick={() => void analyzeFaces(item.file, true)}
                            >
                              Check faces
                            </Button>
                          ) : null}
                        </div>

                        {!faceStatus ? null : !faceStatus.config.faceRecognition ? (
                          <div className="sky-mv-optin">
                            <strong>Recognize people on this computer</strong>
                            <span>
                              Runs locally using ONNX models stored on this host. Clear matches can add a link to People
                              and uncertain faces ask “Is this…?” before saving.
                            </span>
                            <div className="sky-mv-face-actions">
                              <Button size="xs" variant="primary" onClick={() => void enableLocalRecognition()}>
                                Turn on locally
                              </Button>
                            </div>
                          </div>
                        ) : faceStatus.model.status === 'unsupported' ? (
                          <p className="sky-mv-note">{faceStatus.model.error}</p>
                        ) : faceStatus.model.status === 'missing' ? (
                          <div className="sky-mv-optin">
                            <span>
                              Download local model pack <strong>{faceStatus.config.faceModel}</strong> (~
                              {faceStatus.model.approxMb} MB) into <code>~/.sky/models/</code> to detect and match faces
                              offline.
                            </span>
                            <div className="sky-mv-face-actions">
                              <Button
                                size="xs"
                                variant="primary"
                                loading={downloadingModel}
                                onClick={() => void downloadModel()}
                              >
                                Download model
                              </Button>
                            </div>
                          </div>
                        ) : facesError ? (
                          <p className="sky-mv-problem">{facesError}</p>
                        ) : visibleRegions.length === 0 && ignoredRegions.length === 0 ? (
                          <p className="sky-mv-note">
                            {facesLoading ? 'Checking faces locally…' : 'No faces detected in this photo.'}
                          </p>
                        ) : (
                          <>
                            {visibleRegions.map((region, idx) => (
                              <div
                                key={region.regionId}
                                className="sky-mv-face-card"
                                data-selected={
                                  selectedRegionId === region.regionId ||
                                  hoveredRegionId === region.regionId ||
                                  nearRegionId === region.regionId ||
                                  regionMatchesPerson(region.decision, hoveredPerson)
                                    ? 'true'
                                    : undefined
                                }
                                onMouseEnter={() => setHoveredRegionId(region.regionId)}
                                onMouseLeave={() => setHoveredRegionId((cur) => (cur === region.regionId ? null : cur))}
                                onClick={() => setSelectedRegionId(region.regionId)}
                              >
                                <div className="sky-mv-face-head">
                                  <span className="sky-mv-face-title">
                                    <span className="sky-mv-face-num">{idx + 1}</span>
                                    {region.decision.kind === 'auto' ? (
                                      <span>{region.decision.personName}</span>
                                    ) : region.decision.kind === 'tentative' ? (
                                      <span>Is this {region.decision.personName}?</span>
                                    ) : (
                                      <span>Unnamed face</span>
                                    )}
                                  </span>
                                  {region.decision.kind === 'auto' && region.pendingAutoTag ? (
                                    <span className="sky-mv-face-badge" data-tone="sky">
                                      Recognized by Sky
                                    </span>
                                  ) : region.decision.kind === 'tentative' ? (
                                    <span className="sky-mv-face-badge" data-tone="ask">
                                      Suggestion
                                    </span>
                                  ) : null}
                                </div>

                                <div className="sky-mv-face-actions">
                                  {region.decision.kind === 'auto' ? (
                                    <>
                                      {region.pendingAutoTag ? (
                                        <Button
                                          size="xs"
                                          variant="primary"
                                          onClick={() =>
                                            void confirmFacePerson(
                                              region,
                                              region.decision.kind === 'auto' ? region.decision.personName : '',
                                              region.decision.kind === 'auto' ? region.decision.personPath : undefined,
                                            )
                                          }
                                        >
                                          Confirm
                                        </Button>
                                      ) : null}
                                      <Button
                                        size="xs"
                                        onClick={() => {
                                          setPickerRegionId((cur) => (cur === region.regionId ? null : region.regionId))
                                          setFacePickerQuery('')
                                        }}
                                      >
                                        Change person
                                      </Button>
                                      <Button
                                        size="xs"
                                        variant="danger-quiet"
                                        onClick={() =>
                                          void rejectFace(
                                            region,
                                            region.decision.kind === 'auto' ? region.decision.personName : undefined,
                                          )
                                        }
                                      >
                                        Remove
                                      </Button>
                                    </>
                                  ) : region.decision.kind === 'tentative' ? (
                                    <>
                                      <Button
                                        size="xs"
                                        variant="primary"
                                        onClick={() =>
                                          void confirmFacePerson(
                                            region,
                                            region.decision.kind === 'tentative' ? region.decision.personName : '',
                                            region.decision.kind === 'tentative'
                                              ? region.decision.personPath
                                              : undefined,
                                          )
                                        }
                                      >
                                        Yes
                                      </Button>
                                      <Button
                                        size="xs"
                                        onClick={() => {
                                          setPickerRegionId((cur) => (cur === region.regionId ? null : region.regionId))
                                          setFacePickerQuery('')
                                        }}
                                      >
                                        Choose someone else
                                      </Button>
                                      <Button size="xs" onClick={() => void rejectFace(region)}>
                                        Dismiss
                                      </Button>
                                    </>
                                  ) : (
                                    <>
                                      <Button
                                        size="xs"
                                        onClick={() => {
                                          setPickerRegionId((cur) => (cur === region.regionId ? null : region.regionId))
                                          setFacePickerQuery('')
                                        }}
                                      >
                                        Name person
                                      </Button>
                                      <Button
                                        size="xs"
                                        variant="subtle"
                                        onClick={() => void setFaceIgnored(region, true)}
                                      >
                                        Ignore
                                      </Button>
                                    </>
                                  )}
                                </div>

                                {pickerRegionId === region.regionId ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                    <TextInput
                                      size="xs"
                                      placeholder="Search People…"
                                      value={facePickerQuery}
                                      onChange={(event) => setFacePickerQuery(event.currentTarget.value)}
                                      onKeyDown={(event) => {
                                        if (event.key === 'Enter' && facePickerQuery.trim()) {
                                          event.preventDefault()
                                          const trimmed = facePickerQuery.trim()
                                          const fresh =
                                            facePickerCompletion.query === trimmed
                                              ? facePickerCompletion.items[0]
                                              : undefined
                                          void confirmFacePerson(region, fresh ? fresh.value : trimmed, fresh?.path)
                                        }
                                      }}
                                    />
                                    {facePickerOptions.length > 0 ? (
                                      <div className="sky-mv-picker-list">
                                        {facePickerOptions.slice(0, 6).map((opt) => (
                                          <button
                                            key={opt.path ?? opt.value}
                                            type="button"
                                            className="sky-mv-picker-opt"
                                            onClick={() => void confirmFacePerson(region, opt.value, opt.path)}
                                          >
                                            <span>{opt.label ?? opt.value}</span>
                                            {opt.hint ? <span className="sky-mv-picker-hint">{opt.hint}</span> : null}
                                          </button>
                                        ))}
                                      </div>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            ))}

                            {ignoredRegions.length > 0 ? (
                              <div className="sky-mv-ignored-bar">
                                <span className="sky-mv-note">
                                  {ignoredRegions.length} ignored {ignoredRegions.length === 1 ? 'face' : 'faces'}
                                </span>
                                <Button
                                  size="compact-xs"
                                  variant="subtle"
                                  onClick={() => setShowIgnoredFaces((v) => !v)}
                                >
                                  {showIgnoredFaces ? 'Hide' : 'Show'}
                                </Button>
                              </div>
                            ) : null}

                            {showIgnoredFaces
                              ? ignoredRegions.map((region, idx) => (
                                  <div
                                    key={region.regionId}
                                    className="sky-mv-face-card"
                                    data-ignored="true"
                                    data-selected={hoveredRegionId === region.regionId ? 'true' : undefined}
                                    onMouseEnter={() => setHoveredRegionId(region.regionId)}
                                    onMouseLeave={() =>
                                      setHoveredRegionId((cur) => (cur === region.regionId ? null : cur))
                                    }
                                  >
                                    <div className="sky-mv-face-head">
                                      <span className="sky-mv-face-title">
                                        <span className="sky-mv-face-num">{visibleRegions.length + idx + 1}</span>
                                        <span>Ignored face</span>
                                      </span>
                                    </div>
                                    <div className="sky-mv-face-actions">
                                      <Button size="xs" onClick={() => void setFaceIgnored(region, false)}>
                                        Restore
                                      </Button>
                                    </div>
                                  </div>
                                ))
                              : null}
                          </>
                        )}
                      </section>
                    ) : null}
                  </>
                ) : null}
              </aside>
            ) : null}
          </div>
        </>
      ) : null}
    </Modal>
  )
}
