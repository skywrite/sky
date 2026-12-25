import './PhotosSettingsCard.css'
import { Button, Modal, Select } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { FaceRecognitionModelId } from '#shared/config/types.ts'
import { saveSetting, type SettingsData } from '../settings.tsx'
import { Block, OnOff, plural, Row } from '../settingsBlocks.tsx'

interface FaceStatusResponse {
  config: {
    faceRecognition: boolean
    faceModel: FaceRecognitionModelId
    autoDescribe: boolean
    firstNamesInFilenames: boolean
  }
  model: {
    modelId: FaceRecognitionModelId
    status: 'ready' | 'missing' | 'downloading' | 'unsupported'
    approxMb: number
    error?: string
  }
  packs: Array<{
    id: FaceRecognitionModelId
    label: string
    description: string
    licenseSummary: string
    nonCommercialOnly: boolean
    approxMb: number
  }>
  summary: {
    totalExamples: number
    peopleCount: number
    byPerson: Record<string, number>
  }
}

export function PhotosSettingsCard({
  data,
  onSaved,
}: {
  data: SettingsData
  onSaved: (message: string) => Promise<void>
}) {
  const photos = data.photos ?? {
    faceRecognition: false,
    faceModel: 'buffalo_l' as FaceRecognitionModelId,
    autoDescribe: true,
    firstNamesInFilenames: true,
  }
  const [status, setStatus] = useState<FaceStatusResponse | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [error, setError] = useState('')
  const [clearError, setClearError] = useState('')

  const loadStatus = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/docs/_api/media/faces/status', signal ? { signal } : undefined)
      if (!signal?.aborted && res.ok) setStatus((await res.json()) as FaceStatusResponse)
    } catch {
      // Service availability is surfaced by the parent Settings page.
    }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    void loadStatus(abort.signal)
    return () => abort.abort()
  }, [loadStatus, photos.faceModel, photos.faceRecognition])

  const updateKey = async (key: string, value: string, message: string) => {
    if (busyKey) return
    setBusyKey(key)
    setError('')
    try {
      const refusal = await saveSetting(key, value)
      if (refusal) setError(refusal)
      else {
        await onSaved(message)
        await loadStatus()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save photo settings.')
    } finally {
      setBusyKey(null)
    }
  }

  const downloadModel = async () => {
    setDownloading(true)
    setError('')
    try {
      const res = await fetch('/docs/_api/media/faces/download', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ modelId: photos.faceModel }),
      })
      const body = (await res.json().catch(() => ({}))) as { message?: string }
      if (!res.ok) setError(body.message ?? 'Could not download the local face model.')
      else {
        await loadStatus()
        await onSaved('Local face recognition model downloaded.')
      }
    } catch {
      setError('Could not reach Sky to download the local face model.')
    } finally {
      setDownloading(false)
    }
  }

  const clearRecognitionData = async () => {
    setClearing(true)
    setClearError('')
    setError('')
    try {
      const res = await fetch('/docs/_api/media/faces/clear', { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as { message?: string }
      if (!res.ok) setClearError(body.message ?? 'Could not clear local recognition data.')
      else {
        setConfirmClear(false)
        await loadStatus()
        await onSaved('Cleared local face recognition data.')
      }
    } catch {
      setClearError('Could not reach Sky to clear recognition data.')
    } finally {
      setClearing(false)
    }
  }

  const activePack = status?.packs.find((p) => p.id === photos.faceModel)
  const modelStatus = status?.model
  const summary = status?.summary

  return (
    <div className="sky-photos-settings">
      <Block
        head="Photos & Local Face Recognition"
        note="Face detection and matching run locally inside Sky using ONNX Runtime. Confirmed face examples stay in your local Sky data folder on this computer and are never synced into your notebook."
      >
        <Row
          label="Recognize people on this computer"
          sub="Detect faces in photos locally. Clear matches can add a link to People, and uncertain faces ask “Is this…?” before saving."
        >
          <OnOff
            label="Recognize people on this computer"
            value={photos.faceRecognition}
            disabled={busyKey !== null}
            onChange={(on) =>
              void updateKey(
                'photos.faceRecognition',
                String(on),
                on ? 'Turned on local face recognition.' : 'Turned off local face recognition.',
              )
            }
          />
        </Row>

        <Row
          label="Local face model"
          sub={
            activePack
              ? `${activePack.description} License: ${activePack.licenseSummary}.`
              : 'Choose the ONNX model pack downloaded on demand into ~/.sky/models/face/.'
          }
        >
          <div className="sky-photos-model-meta">
            <div className="sky-photos-model-controls">
              <Select
                size="sm"
                aria-label="Local face model"
                allowDeselect={false}
                disabled={busyKey !== null || downloading}
                value={photos.faceModel}
                data={[
                  { value: 'buffalo_l', label: 'buffalo_l (Immich default)' },
                  { value: 'auraface_v1', label: 'auraface_v1 (Apache 2.0)' },
                ]}
                onChange={(value) => {
                  if (!value || value === photos.faceModel) return
                  void updateKey('photos.faceModel', value, `Selected ${value} for local face recognition.`)
                }}
              />
              {modelStatus?.status === 'missing' ? (
                <Button size="sm" variant="primary" loading={downloading} onClick={() => void downloadModel()}>
                  Download (~{modelStatus.approxMb} MB)
                </Button>
              ) : null}
            </div>
            {modelStatus ? (
              <span className="sky-photos-model-status" data-state={modelStatus.status}>
                {modelStatus.status === 'ready'
                  ? 'Downloaded and ready on this computer'
                  : modelStatus.status === 'downloading'
                    ? `Downloading (~${modelStatus.approxMb} MB)…`
                    : modelStatus.status === 'unsupported'
                      ? (modelStatus.error ?? 'Not supported on this CPU/OS')
                      : `Not downloaded yet (~${modelStatus.approxMb} MB)`}
              </span>
            ) : null}
          </div>
        </Row>

        <Row
          label="Describe and rename dropped photos and short videos"
          sub="When attaching camera files like IMG_4821.HEIC, VID_….mp4, or short clips, ask the Photo & video descriptions model for a descriptive filename (YYYY-MM-DD_Summary.ext) and caption. Custom filenames are always kept."
        >
          <OnOff
            label="Describe and rename dropped photos and short videos"
            value={photos.autoDescribe}
            disabled={busyKey !== null}
            onChange={(on) =>
              void updateKey(
                'photos.autoDescribe',
                String(on),
                on
                  ? 'Turned on automatic photo and video descriptions.'
                  : 'Turned off automatic photo and video descriptions.',
              )
            }
          />
        </Row>

        <Row
          label="Include first names in filenames"
          sub="Automatically rename photos and videos to include tagged people’s first names (YYYY-MM-DD_First-Name_Scene.ext) when you identify or tag them, with one-click Undo."
        >
          <OnOff
            label="Include first names in filenames"
            value={photos.firstNamesInFilenames}
            disabled={busyKey !== null}
            onChange={(on) =>
              void updateKey(
                'photos.firstNamesInFilenames',
                String(on),
                on ? 'Allowed first names in generated filenames.' : 'Removed first names from generated filenames.',
              )
            }
          />
        </Row>

        <Row
          label="Local recognition data"
          sub={
            summary && summary.totalExamples > 0
              ? `${plural(summary.totalExamples, 'confirmed example')} across ${plural(summary.peopleCount, 'person', 'people')} stored on this computer.`
              : 'No local face examples stored yet.'
          }
          last
        >
          <Button
            size="sm"
            variant="danger-quiet"
            disabled={!summary || summary.totalExamples === 0}
            onClick={() => setConfirmClear(true)}
          >
            Clear recognition data
          </Button>
        </Row>

        {error ? (
          <p className="sky-photos-error" role="alert">
            {error}
          </p>
        ) : null}
      </Block>

      <Modal
        opened={confirmClear}
        onClose={() => {
          if (!clearing) {
            setConfirmClear(false)
            setClearError('')
          }
        }}
        title="Clear local face recognition data?"
        centered
      >
        <div className="sky-confirm">
          <p style={{ margin: 0, color: 'var(--sky-text-2)' }}>
            This deletes all local face vectors and pending match records stored on this computer. Visible{' '}
            <code>rel:</code> tags, captions, filenames, and original photos in your notebook are never changed.
          </p>
          {clearError ? (
            <p className="sky-photos-error" role="alert" style={{ margin: 0 }}>
              {clearError}
            </p>
          ) : null}
          <div className="sky-dialog-actions">
            <Button variant="secondary" disabled={clearing} onClick={() => setConfirmClear(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={clearing} onClick={() => void clearRecognitionData()}>
              Clear recognition data
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
