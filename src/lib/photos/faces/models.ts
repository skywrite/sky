import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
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
  /** Expected lowercase hex SHA-256 digest (Git LFS OID) verified before activating the downloaded weights. */
  sha256: string
  /** Hard upper bound in bytes to guard against unbounded download streams. */
  maxBytes: number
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
        sha256: '5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91',
        maxBytes: 25 * 1024 * 1024,
        approxMb: 17,
      },
      {
        filename: 'w600k_r50.onnx',
        role: 'recognizer',
        url: 'https://huggingface.co/immich-app/buffalo_l/resolve/main/recognition/model.onnx',
        sha256: '4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43',
        maxBytes: 200 * 1024 * 1024,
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
    // Both w600k_r50.onnx and fal/AuraFace-v1 glintr100.onnx follow InsightFace ArcFaceONNX (`swapRB=True` -> RGB).
    recognizerColorOrder: 'rgb',
    files: [
      {
        filename: 'scrfd_10g_bnkps.onnx',
        role: 'detector',
        url: 'https://huggingface.co/fal/AuraFace-v1/resolve/main/scrfd_10g_bnkps.onnx',
        sha256: '5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91',
        maxBytes: 25 * 1024 * 1024,
        approxMb: 17,
      },
      {
        filename: 'glintr100.onnx',
        role: 'recognizer',
        url: 'https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx',
        sha256: 'a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60',
        maxBytes: 300 * 1024 * 1024,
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

const MODEL_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000

async function streamResponseToVerifiedFile(
  res: Response,
  partialPath: string,
  file: FaceModelFileSpec,
  verifySha256: boolean,
): Promise<void> {
  const contentType = res.headers.get('content-type')?.toLowerCase() ?? ''
  if (contentType.includes('text/html')) {
    throw new Error(`Unexpected HTML response while downloading ${file.filename}. Check your network connection.`)
  }
  const hasher = createHash('sha256')
  const out = createWriteStream(partialPath, { mode: 0o600 })
  let totalBytes = 0

  const writeChunk = (chunk: Uint8Array): Promise<void> =>
    new Promise((resolve, reject) => {
      const ok = out.write(chunk, (err) => {
        if (err) reject(err)
      })
      if (ok) resolve()
      else out.once('drain', resolve)
    })

  try {
    if (res.body) {
      const reader = res.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        totalBytes += value.byteLength
        if (totalBytes > file.maxBytes) {
          await reader.cancel().catch(() => {})
          throw new Error(`Download for ${file.filename} exceeded expected size limit.`)
        }
        hasher.update(value)
        await writeChunk(value)
      }
    } else {
      const bytes = new Uint8Array(await res.arrayBuffer())
      totalBytes = bytes.byteLength
      if (totalBytes > file.maxBytes) {
        throw new Error(`Download for ${file.filename} exceeded expected size limit.`)
      }
      hasher.update(bytes)
      await writeChunk(bytes)
    }
    await new Promise<void>((resolve, reject) => {
      out.once('error', reject)
      out.end(() => resolve())
    })
  } catch (err) {
    out.destroy()
    throw err
  }

  if (totalBytes < 1024) throw new Error(`Downloaded ${file.filename} appears truncated.`)
  if (verifySha256) {
    const digest = hasher.digest('hex')
    if (digest !== file.sha256) {
      throw new Error(
        `Integrity check failed for ${file.filename} (expected SHA-256 ${file.sha256.slice(0, 12)}…, got ${digest.slice(0, 12)}…).`,
      )
    }
  }
}

/**
 * Download the selected ONNX face model pack into `DIR_SKY_LOCAL/models/face/<pack>/`.
 * Streams to `.partial` files and verifies expected SHA-256 digests before atomic rename.
 */
export async function downloadFaceModelPack(
  modelId: FaceRecognitionModelId,
  options: { skyLocalDir?: string; fetchImpl?: typeof fetch; verifySha256?: boolean; timeoutMs?: number } = {},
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
  const verifySha256 = options.verifySha256 ?? true
  const timeoutMs = options.timeoutMs ?? MODEL_DOWNLOAD_TIMEOUT_MS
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
        const res = await doFetch(file.url, { signal: AbortSignal.timeout(timeoutMs) })
        if (!res.ok) throw new Error(`Download failed for ${file.filename} (HTTP ${res.status}).`)
        await streamResponseToVerifiedFile(res, partial, file, verifySha256)
        await rename(partial, target)
      } finally {
        await rm(partial, { force: true }).catch(() => {})
      }
    }
  })()

  activeDownloads.set(dir, work)
  try {
    await work
  } finally {
    if (activeDownloads.get(dir) === work) activeDownloads.delete(dir)
  }
  return paths
}
