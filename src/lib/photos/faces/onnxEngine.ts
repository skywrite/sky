import sharp from 'sharp'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import type { FaceRecognitionModelId } from '#shared/config/types.ts'
import { convertPhotoToStrippedJpeg } from '../preview.ts'
import { ALIGNED_FACE_SIZE, alignFaceToTensor } from './align.ts'
import { FACE_MODEL_PACKS, facePackPaths, facePlatformSupport, getFaceModelStatus } from './models.ts'
import { decodeScrfdOutputs, type NormalizedFaceBox, prepareScrfdInput, SCRFD_INPUT_SIZE } from './scrfd.ts'

export interface DetectedFaceEmbedding {
  box: NormalizedFaceBox
  score: number
  /** Unit-length L2-normalized embedding vector (typically 512-d). */
  embedding: number[]
}

export interface FaceDetectionEngine {
  readonly modelId: FaceRecognitionModelId
  detectAndEmbed(imagePath: string): Promise<DetectedFaceEmbedding[]>
}

function l2Normalize(vec: Float32Array | readonly number[]): number[] {
  let norm = 0
  for (let i = 0; i < vec.length; i++) norm += vec[i]! * vec[i]!
  const denom = Math.sqrt(norm) || 1
  const out = new Array<number>(vec.length)
  for (let i = 0; i < vec.length; i++) out[i] = vec[i]! / denom
  return out
}

async function decodeOrientedRgb(imagePath: string): Promise<{ rgb: Uint8Array; width: number; height: number }> {
  const loadFrom = async (source: string | Uint8Array) => {
    const { data, info } = await sharp(source, { limitInputPixels: 100_000_000 })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .toColorspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true })
    return { rgb: new Uint8Array(data), width: info.width, height: info.height }
  }
  try {
    return await loadFrom(imagePath)
  } catch {
    // Fallback via stripped JPEG conversion for macOS HEIC/HEIF when sharp lacks libheif.
    const jpeg = await convertPhotoToStrippedJpeg(imagePath, { width: 1600, quality: 92 })
    return loadFrom(jpeg)
  }
}

type OrtModule = typeof import('onnxruntime-node')
type OrtSession = import('onnxruntime-node').InferenceSession

interface LoadedSessions {
  modelId: FaceRecognitionModelId
  detector: OrtSession
  recognizer: OrtSession
  ort: OrtModule
}

const sessionCache = new Map<string, Promise<LoadedSessions>>()
let inferenceQueue: Promise<void> = Promise.resolve()

function serializeInference<T>(fn: () => Promise<T>): Promise<T> {
  const next = inferenceQueue.then(fn)
  inferenceQueue = next.then(
    () => {},
    () => {},
  )
  return next
}

async function createSessionWithFallback(ort: OrtModule, modelPath: string, providers: string[]): Promise<OrtSession> {
  try {
    return await ort.InferenceSession.create(modelPath, { executionProviders: providers })
  } catch (err) {
    if (providers.length === 1 && providers[0] === 'cpu') throw err
    return await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] })
  }
}

/** Release cached ONNX sessions (e.g. after switching model packs or disabling face recognition). */
export async function releaseOnnxSessions(modelId?: FaceRecognitionModelId): Promise<void> {
  for (const [key, promise] of sessionCache.entries()) {
    if (modelId && !key.endsWith(`:${modelId}`)) continue
    sessionCache.delete(key)
    const loaded = await promise.catch(() => null)
    if (loaded) {
      await loaded.detector.release?.().catch(() => {})
      await loaded.recognizer.release?.().catch(() => {})
    }
  }
}

async function loadOnnxSessions(modelId: FaceRecognitionModelId, skyLocalDir: string): Promise<LoadedSessions> {
  const cacheKey = `${skyLocalDir}:${modelId}`
  const cached = sessionCache.get(cacheKey)
  if (cached) return cached

  const loader = (async () => {
    const platform = facePlatformSupport()
    if (!platform.supported) {
      throw new Error(platform.reason ?? 'Local face recognition is unavailable on this platform.')
    }
    const status = await getFaceModelStatus(modelId, skyLocalDir)
    if (status.status !== 'ready') {
      throw new Error(
        `Local face recognition model "${FACE_MODEL_PACKS[modelId].label}" is not downloaded yet. Enable and download it in Settings → AI → Models.`,
      )
    }
    const ort = await import('onnxruntime-node')
    const { detectorPath, recognizerPath } = facePackPaths(modelId, skyLocalDir)
    const detector = await createSessionWithFallback(ort, detectorPath, platform.detectionProviders)
    try {
      const recognizer = await createSessionWithFallback(ort, recognizerPath, platform.recognitionProviders)
      return { modelId, detector, recognizer, ort }
    } catch (err) {
      await detector.release?.().catch(() => {})
      throw err
    }
  })()

  sessionCache.set(cacheKey, loader)
  try {
    return await loader
  } catch (err) {
    if (sessionCache.get(cacheKey) === loader) sessionCache.delete(cacheKey)
    throw err
  }
}

/**
 * Create a local ONNX Runtime face detection & recognition engine running completely inside Sky.
 * Uses CoreML on Apple Silicon (`darwin/arm64`), DirectML on Windows, CUDA/CPU on Linux.
 */
export function createOnnxFaceEngine(
  modelId: FaceRecognitionModelId,
  options: { skyLocalDir?: string } = {},
): FaceDetectionEngine {
  const skyLocalDir = options.skyLocalDir ?? DIR_SKY_LOCAL
  const pack = FACE_MODEL_PACKS[modelId]

  return {
    modelId,
    async detectAndEmbed(imagePath: string): Promise<DetectedFaceEmbedding[]> {
      return await serializeInference(async () => {
        const { detector, recognizer, ort } = await loadOnnxSessions(modelId, skyLocalDir)
        const { rgb, width, height } = await decodeOrientedRgb(imagePath)
        const { tensor: detData, scale } = prepareScrfdInput(rgb, width, height, SCRFD_INPUT_SIZE)

        const detInputName = detector.inputNames[0]!
        const detTensor = new ort.Tensor('float32', detData, [1, 3, SCRFD_INPUT_SIZE, SCRFD_INPUT_SIZE])
        const detResult = await detector.run({ [detInputName]: detTensor })

        let detected: ReturnType<typeof decodeScrfdOutputs>
        try {
          const detOutputs = detector.outputNames.map((name) => {
            const t = detResult[name]!
            return { data: t.data as Float32Array, dims: t.dims as readonly number[] }
          })
          detected = decodeScrfdOutputs(detOutputs, width, height, scale)
        } finally {
          detTensor.dispose?.()
          for (const tensor of Object.values(detResult)) tensor?.dispose?.()
        }
        if (detected.length === 0) return []

        const recInputName = recognizer.inputNames[0]!
        const recOutputName = recognizer.outputNames[0]!
        const results: DetectedFaceEmbedding[] = []

        for (const face of detected) {
          const aligned = alignFaceToTensor(rgb, width, height, face.landmarks, pack.recognizerColorOrder)
          const recTensor = new ort.Tensor('float32', aligned, [1, 3, ALIGNED_FACE_SIZE, ALIGNED_FACE_SIZE])
          const recResult = await recognizer.run({ [recInputName]: recTensor })
          try {
            const rawVec = recResult[recOutputName]!.data as Float32Array
            results.push({
              box: face.box,
              score: face.score,
              embedding: l2Normalize(rawVec),
            })
          } finally {
            recTensor.dispose?.()
            for (const tensor of Object.values(recResult)) tensor?.dispose?.()
          }
        }

        return results
      })
    },
  }
}
