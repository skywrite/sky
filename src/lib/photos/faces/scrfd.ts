/**
 * SCRFD (`det_10g.onnx` / `scrfd_10g_bnkps.onnx`) preprocessing and anchor decoding.
 * Produces normalized `[0..1]` face bounding boxes and 5 pixel-space landmarks.
 */

import type { Point2D } from './align.ts'

export const SCRFD_INPUT_SIZE = 640
const STRIDES = [8, 16, 32] as const
const NUM_ANCHORS = 2

export interface NormalizedFaceBox {
  x: number
  y: number
  w: number
  h: number
}

export interface RawDetectedFace {
  /** Normalized `[0..1]` bounding box relative to the oriented source image. */
  box: NormalizedFaceBox
  /** Detection confidence `[0..1]`. */
  score: number
  /** 5 facial landmarks in original oriented pixel coordinates. */
  landmarks: readonly Point2D[]
}

/**
 * Letterbox an RGB pixel buffer into a `640x640` NCHW Float32Array normalized as `(px - 127.5) / 128.0`.
 * Returns the tensor plus the scale ratio used to map detections back to original pixels.
 */
export function prepareScrfdInput(
  rgb: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  inputSize = SCRFD_INPUT_SIZE,
): { tensor: Float32Array; scale: number } {
  const scale = Math.min(inputSize / srcWidth, inputSize / srcHeight)
  const newW = Math.max(1, Math.round(srcWidth * scale))
  const newH = Math.max(1, Math.round(srcHeight * scale))
  const plane = inputSize * inputSize
  const tensor = new Float32Array(3 * plane)
  // Zero-padded letterbox border corresponds to (0 - 127.5) / 128.0.
  tensor.fill(-127.5 / 128.0)

  for (let y = 0; y < newH; y++) {
    const sy = Math.min(srcHeight - 1, Math.floor(y / scale))
    for (let x = 0; x < newW; x++) {
      const sx = Math.min(srcWidth - 1, Math.floor(x / scale))
      const srcIdx = (sy * srcWidth + sx) * 3
      const dstIdx = y * inputSize + x
      tensor[dstIdx] = (rgb[srcIdx]! - 127.5) / 128.0
      tensor[plane + dstIdx] = (rgb[srcIdx + 1]! - 127.5) / 128.0
      tensor[2 * plane + dstIdx] = (rgb[srcIdx + 2]! - 127.5) / 128.0
    }
  }

  return { tensor, scale }
}

interface Candidate {
  x1: number
  y1: number
  x2: number
  y2: number
  score: number
  landmarks: Point2D[]
}

function iou(a: Candidate, b: Candidate): number {
  const xx1 = Math.max(a.x1, b.x1)
  const yy1 = Math.max(a.y1, b.y1)
  const xx2 = Math.min(a.x2, b.x2)
  const yy2 = Math.min(a.y2, b.y2)
  const w = Math.max(0, xx2 - xx1)
  const h = Math.max(0, yy2 - yy1)
  const inter = w * h
  if (inter <= 0) return 0
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1)
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1)
  return inter / (areaA + areaB - inter)
}

/**
 * Decode SCRFD ONNX output tensors (9 outputs: 3 scores, 3 bboxes, 3 keypoints across strides 8/16/32).
 * Handles both `[N, C]` and `[1, N, C]` output layouts exported across InsightFace/AuraFace checkpoints.
 */
export function decodeScrfdOutputs(
  outputs: ReadonlyArray<{ data: Float32Array; dims: readonly number[] }>,
  srcWidth: number,
  srcHeight: number,
  scale: number,
  options: { scoreThreshold?: number; nmsThreshold?: number; inputSize?: number } = {},
): RawDetectedFace[] {
  const scoreThreshold = options.scoreThreshold ?? 0.5
  const nmsThreshold = options.nmsThreshold ?? 0.4
  const inputSize = options.inputSize ?? SCRFD_INPUT_SIZE

  if (outputs.length < 9) return []

  const scoresByStride = new Map<number, Float32Array>()
  const bboxesByStride = new Map<number, Float32Array>()
  const kpsByStride = new Map<number, Float32Array>()

  const countForStride = (s: number) => Math.ceil(inputSize / s) * Math.ceil(inputSize / s) * NUM_ANCHORS

  for (const out of outputs) {
    const dims = out.dims
    const lastDim = dims[dims.length - 1] ?? 1
    const count = dims.length >= 2 ? (dims[dims.length - 2] ?? 0) : out.data.length / lastDim
    const stride = STRIDES.find((s) => countForStride(s) === count)
    if (!stride) continue
    if (lastDim === 1) scoresByStride.set(stride, out.data)
    else if (lastDim === 4) bboxesByStride.set(stride, out.data)
    else if (lastDim === 10) kpsByStride.set(stride, out.data)
  }

  const candidates: Candidate[] = []
  for (const stride of STRIDES) {
    const scores = scoresByStride.get(stride)
    const bboxes = bboxesByStride.get(stride)
    const kps = kpsByStride.get(stride)
    if (!scores || !bboxes || !kps) continue

    const cols = Math.ceil(inputSize / stride)
    const rows = Math.ceil(inputSize / stride)
    let anchorIdx = 0
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const cx = col * stride
        const cy = row * stride
        for (let a = 0; a < NUM_ANCHORS; a++) {
          const score = scores[anchorIdx]!
          if (score >= scoreThreshold) {
            const bOff = anchorIdx * 4
            const x1 = Math.max(0, (cx - bboxes[bOff]! * stride) / scale)
            const y1 = Math.max(0, (cy - bboxes[bOff + 1]! * stride) / scale)
            const x2 = Math.min(srcWidth, (cx + bboxes[bOff + 2]! * stride) / scale)
            const y2 = Math.min(srcHeight, (cy + bboxes[bOff + 3]! * stride) / scale)

            const kOff = anchorIdx * 10
            const landmarks: Point2D[] = []
            for (let k = 0; k < 5; k++) {
              landmarks.push({
                x: (cx + kps[kOff + k * 2]! * stride) / scale,
                y: (cy + kps[kOff + k * 2 + 1]! * stride) / scale,
              })
            }
            if (x2 - x1 >= 16 && y2 - y1 >= 16) {
              candidates.push({ x1, y1, x2, y2, score, landmarks })
            }
          }
          anchorIdx++
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score)
  const kept: Candidate[] = []
  for (const cand of candidates) {
    if (kept.some((other) => iou(cand, other) > nmsThreshold)) continue
    kept.push(cand)
  }

  return kept
    .sort((a, b) => a.x1 - b.x1)
    .map((c) => ({
      box: {
        x: Math.max(0, Math.min(1, c.x1 / srcWidth)),
        y: Math.max(0, Math.min(1, c.y1 / srcHeight)),
        w: Math.max(0, Math.min(1, (c.x2 - c.x1) / srcWidth)),
        h: Math.max(0, Math.min(1, (c.y2 - c.y1) / srcHeight)),
      },
      score: c.score,
      landmarks: c.landmarks,
    }))
}
