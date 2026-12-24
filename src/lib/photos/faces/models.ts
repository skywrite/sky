import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import type { FaceRecognitionModelId } from '#shared/config/types.ts'

export interface FaceModelFileSpec {
  /** Local filename inside `<modelsRoot>/<packId>/`. */
  filename: string
  /** Role in the two-stage ONNX pipeline. */
  role: 'detector' | 'recognizer'
  /** Direct HTTPS download URL used only when the owner enables & downloads the pack. */
  url: string
  /** Approximate download size in megabytes for UI display. */
  approxMb: number
}

export interface FaceModelPack {
  id: FaceRecognitionModelId
  label: string
  description: string
  licenseSummary: string
  nonCommercialOnly: boolean
  embeddingDim: number
  /** Input channel order expected by the recognition ONNX graph. */
  recognizerColorOrder: 'rgb' | 'bgr'
  files: readonly [FaceModelFileSpec, FaceModelFileSpec]
}

/**
 * Supported local ONNX face recognition packs.
 * Weights are never bundled in git; they are downloaded on demand into `DIR_SKY_LOCAL/models/face/`.
 */
export const FACE_MODEL_PACKS: Record<FaceRecognitionModelId, FaceModelPack> = {
  buffalo_l: {
    id: 'buffalo_l',
    label: 'InsightFace buffalo_l (Immich default)',
    description: 'SCRFD detector + ArcFace ResNet-50 (512-d). Best real-world accuracy for personal photo libraries.',
    licenseSummary: 'InsightFace non-commercial / personal research weights (code MIT)',
    nonCommercialOnly: true,
    embeddingDim: 512,
    recognizerColorOrder: 'rgb',
    files: [
      {
        filename: 'det_10g.onnx',
        role: 'detector',
        url: 'https://huggingface.co/immich-app/buffalo_l/resolve/main/detection/model.onnx',
        approxMb: 17,
      },
      {
        filename: 'w600k_r50.onnx',
        role: 'recognizer',
        url: 'https://huggingface.co/immich-app/buffalo_l/resolve/main/recognition/model.onnx',
        approxMb: 174,
      },
    ],
  },
  auraface_v1: {
    id: 'auraface_v1',
    label: 'AuraFace v1 (Apache 2.0)',
    description: 'SCRFD detector + Apache-2.0 ResNet-100 (512-d). Permissive commercial-safe recognition weights.',
    licenseSummary: 'Apache 2.0 recognition weights (fal/AuraFace-v1)',
    nonCommercialOnly: false,
    embeddingDim: 512,
    recognizerColorOrder: 'bgr',
    files: [
      {
        filename: 'scrfd_10g_bnkps.onnx',
        role: 'detector',
        url: 'https://huggingface.co/fal/AuraFace-v1/resolve/main/scrfd_10g_bnkps.onnx',
        approxMb: 17,
      },
      {
        filename: 'glintr100.onnx',
        role: 'recognizer',
        url: 'https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx',
        approxMb: 261,
      },
    ],
  },
}

export interface FacePlatformSupport {
  platform: NodeJS.Platform
  arch: string
  supported: boolean
  /** Preferred execution providers for the recognition model, ordered fastest-first. */
  recognitionProviders: string[]
  /** Preferred execution providers for the lightweight detector (CPU avoids dispatch overhead on tiny nets). */
  detectionProviders: string[]
  reason?: string
}

/** Determine ONNX Runtime execution provider support for the current (or specified) OS & CPU architecture. */
export function facePlatformSupport(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): FacePlatformSupport {
  if (platform === 'darwin' && arch === 'arm64') {
    return {
      platform,
      arch,
      supported: true,
      detectionProviders: ['cpu'],
      recognitionProviders: ['coreml', 'cpu'],
    }
  }
  if (platform === 'win32' && (arch === 'x64' || arch === 'arm64')) {
    return {
      platform,
      arch,
      supported: true,
      detectionProviders: ['cpu'],
      recognitionProviders: ['dml', 'cpu'],
    }
  }
  if (platform === 'linux' && arch === 'x64') {
    return {
      platform,
      arch,
      supported: true,
      detectionProviders: ['cpu'],
      recognitionProviders: ['cuda', 'cpu'],
    }
  }
  if (platform === 'linux' && arch === 'arm64') {
    return {
      platform,
      arch,
      supported: true,
      detectionProviders: ['cpu'],
      recognitionProviders: ['cpu'],
    }
  }
  return {
    platform,
    arch,
    supported: false,
    detectionProviders: [],
    recognitionProviders: [],
    reason:
      platform === 'darwin' && arch === 'x64'
        ? 'Prebuilt ONNX Runtime binaries are not bundled for Intel Macs (darwin/x64). Photo viewing, captions, and manual tagging still work normally; see src/lib/photos/docs/README.md for Intel Mac options.'
        : `Local ONNX face recognition does not have a prebuilt binary for ${platform}/${arch}.`,
  }
}

export function faceModelsRoot(skyLocalDir = DIR_SKY_LOCAL): string {
  return path.join(skyLocalDir, 'models', 'face')
}

export function facePackDir(modelId: FaceRecognitionModelId, skyLocalDir = DIR_SKY_LOCAL): string {
  return path.join(faceModelsRoot(skyLocalDir), modelId)
}

export interface FacePackPaths {
  detectorPath: string
  recognizerPath: string
}

export function facePackPaths(modelId: FaceRecognitionModelId, skyLocalDir = DIR_SKY_LOCAL): FacePackPaths {
  const pack = FACE_MODEL_PACKS[modelId]
  const dir = facePackDir(modelId, skyLocalDir)
  return {
    detectorPath: path.join(dir, pack.files[0].filename),
    recognizerPath: path.join(dir, pack.files[1].filename),
  }
}

export type FacePackStatus = 'ready' | 'missing' | 'downloading' | 'unsupported'

export interface FaceModelStatusReport {
  modelId: FaceRecognitionModelId
  status: FacePackStatus
  platform: FacePlatformSupport
  approxMb: number
  licenseSummary: string
  nonCommercialOnly: boolean
  downloadedBytes: number
  error?: string
}

const activeDownloads = new Map<string, Promise<void>>()

export async function getFaceModelStatus(
  modelId: FaceRecognitionModelId,
  skyLocalDir = DIR_SKY_LOCAL,
): Promise<FaceModelStatusReport> {
  const pack = FACE_MODEL_PACKS[modelId]
  const platform = facePlatformSupport()
  const approxMb = pack.files.reduce((sum, f) => sum + f.approxMb, 0)
  if (!platform.supported) {
    return {
      modelId,
      status: 'unsupported',
      platform,
      approxMb,
      licenseSummary: pack.licenseSummary,
      nonCommercialOnly: pack.nonCommercialOnly,
      downloadedBytes: 0,
      error: platform.reason,
    }
  }
  const dir = facePackDir(modelId, skyLocalDir)
  if (activeDownloads.has(dir)) {
    return {
      modelId,
      status: 'downloading',
      platform,
      approxMb,
      licenseSummary: pack.licenseSummary,
      nonCommercialOnly: pack.nonCommercialOnly,
      downloadedBytes: 0,
    }
  }
  let downloadedBytes = 0
  let allPresent = true
  for (const file of pack.files) {
    try {
      const info = await stat(path.join(dir, file.filename))
      if (info.isFile() && info.size > 1024) downloadedBytes += info.size
      else allPresent = false
    } catch {
      allPresent = false
    }
  }
  return {
    modelId,
    status: allPresent ? 'ready' : 'missing',
    platform,
    approxMb,
    licenseSummary: pack.licenseSummary,
    nonCommercialOnly: pack.nonCommercialOnly,
    downloadedBytes,
  }
}

/**
 * Download the selected ONNX face model pack into `DIR_SKY_LOCAL/models/face/<pack>/`.
 * Writes atomically via `.partial` files so interrupted downloads never leave corrupt models.
 */
export async function downloadFaceModelPack(
  modelId: FaceRecognitionModelId,
  options: { skyLocalDir?: string; fetchImpl?: typeof fetch } = {},
): Promise<FacePackPaths> {
  const skyLocalDir = options.skyLocalDir ?? DIR_SKY_LOCAL
  const platform = facePlatformSupport()
  if (!platform.supported) {
    throw new Error(platform.reason ?? 'Local face recognition is not supported on this platform.')
  }
  const pack = FACE_MODEL_PACKS[modelId]
  const dir = facePackDir(modelId, skyLocalDir)
  const paths = facePackPaths(modelId, skyLocalDir)

  const existing = activeDownloads.get(dir)
  if (existing) {
    await existing
    return paths
  }

  const doFetch = options.fetchImpl ?? fetch
  const work = (async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    for (const file of pack.files) {
      const target = path.join(dir, file.filename)
      try {
        if ((await stat(target)).size > 1024) continue
      } catch {
        // Needs download.
      }
      const partial = `${target}.${process.pid}.partial`
      try {
        const res = await doFetch(file.url)
        if (!res.ok) throw new Error(`Download failed for ${file.filename} (HTTP ${res.status}).`)
        const bytes = new Uint8Array(await res.arrayBuffer())
        if (bytes.byteLength < 1024) throw new Error(`Downloaded ${file.filename} appears truncated.`)
        await writeFile(partial, bytes, { mode: 0o600 })
        await rename(partial, target)
      } finally {
        await rm(partial, { force: true })
      }
    }
  })()

  activeDownloads.set(dir, work)
  try {
    await work
  } finally {
    activeDownloads.delete(dir)
  }
  return paths
}
