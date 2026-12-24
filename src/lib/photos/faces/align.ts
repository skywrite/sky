/**
 * Pure TypeScript 5-point face alignment to the standard 112x112 ArcFace template
 * using closed-form 2D Umeyama similarity transform + bilinear RGB resampling.
 */

export interface Point2D {
  x: number
  y: number
}

/** Standard ArcFace/InsightFace 112x112 5-point reference landmarks: L-eye, R-eye, nose, L-mouth, R-mouth. */
export const ARCFACE_REF_LANDMARKS: readonly Point2D[] = [
  { x: 38.2946, y: 51.6963 },
  { x: 73.5318, y: 51.5014 },
  { x: 56.0252, y: 71.7366 },
  { x: 41.5493, y: 92.3655 },
  { x: 70.7299, y: 92.2041 },
]

export const ALIGNED_FACE_SIZE = 112

/**
 * 2D similarity transform mapping source points -> destination points:
 *   dst.x = a * src.x - b * src.y + tx
 *   dst.y = b * src.x + a * src.y + ty
 */
export interface SimilarityTransform {
  a: number
  b: number
  tx: number
  ty: number
}

/** Estimate the least-squares 2D similarity transform (scale + rotation + translation) from `src` to `dst`. */
export function estimateSimilarityTransform(
  src: readonly Point2D[],
  dst: readonly Point2D[] = ARCFACE_REF_LANDMARKS,
): SimilarityTransform {
  const n = Math.min(src.length, dst.length)
  if (n < 2) return { a: 1, b: 0, tx: 0, ty: 0 }

  let smx = 0
  let smy = 0
  let dmx = 0
  let dmy = 0
  for (let i = 0; i < n; i++) {
    smx += src[i]!.x
    smy += src[i]!.y
    dmx += dst[i]!.x
    dmy += dst[i]!.y
  }
  smx /= n
  smy /= n
  dmx /= n
  dmy /= n

  let varSrc = 0
  let dot = 0
  let cross = 0
  for (let i = 0; i < n; i++) {
    const sx = src[i]!.x - smx
    const sy = src[i]!.y - smy
    const dx = dst[i]!.x - dmx
    const dy = dst[i]!.y - dmy
    varSrc += sx * sx + sy * sy
    dot += sx * dx + sy * dy
    cross += sx * dy - sy * dx
  }

  if (varSrc < 1e-8) return { a: 1, b: 0, tx: dmx - smx, ty: dmy - smy }

  const a = dot / varSrc
  const b = cross / varSrc
  const tx = dmx - (a * smx - b * smy)
  const ty = dmy - (b * smx + a * smy)
  return { a, b, tx, ty }
}

export function invertSimilarityTransform(t: SimilarityTransform): SimilarityTransform {
  const det = t.a * t.a + t.b * t.b
  if (det < 1e-12) return { a: 1, b: 0, tx: 0, ty: 0 }
  const ia = t.a / det
  const ib = -t.b / det
  const itx = -(ia * t.tx - ib * t.ty)
  const ity = -(ib * t.tx + ia * t.ty)
  return { a: ia, b: ib, tx: itx, ty: ity }
}

/**
 * Warp an interleaved RGB pixel buffer (`width * height * 3`) into a 112x112 aligned crop
 * normalized to `[-1, 1]` in NCHW `[1, 3, 112, 112]` layout for ArcFace/AuraFace ONNX models.
 */
export function alignFaceToTensor(
  rgb: Uint8Array,
  width: number,
  height: number,
  landmarks: readonly Point2D[],
  colorOrder: 'rgb' | 'bgr' = 'rgb',
): Float32Array {
  const forward = estimateSimilarityTransform(landmarks, ARCFACE_REF_LANDMARKS)
  const inv = invertSimilarityTransform(forward)
  const size = ALIGNED_FACE_SIZE
  const plane = size * size
  const tensor = new Float32Array(3 * plane)

  const c0 = colorOrder === 'bgr' ? 2 : 0
  const c1 = 1
  const c2 = colorOrder === 'bgr' ? 0 : 2

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sx = inv.a * x - inv.b * y + inv.tx
      const sy = inv.b * x + inv.a * y + inv.ty
      const outIdx = y * size + x

      if (sx < 0 || sy < 0 || sx > width - 1 || sy > height - 1) {
        tensor[outIdx] = -1
        tensor[plane + outIdx] = -1
        tensor[2 * plane + outIdx] = -1
        continue
      }

      const x0 = Math.floor(sx)
      const y0 = Math.floor(sy)
      const x1 = Math.min(x0 + 1, width - 1)
      const y1 = Math.min(y0 + 1, height - 1)
      const wx = sx - x0
      const wy = sy - y0

      const i00 = (y0 * width + x0) * 3
      const i10 = (y0 * width + x1) * 3
      const i01 = (y1 * width + x0) * 3
      const i11 = (y1 * width + x1) * 3

      const sample = (ch: number) => {
        const top = rgb[i00 + ch]! * (1 - wx) + rgb[i10 + ch]! * wx
        const bot = rgb[i01 + ch]! * (1 - wx) + rgb[i11 + ch]! * wx
        return (top * (1 - wy) + bot * wy - 127.5) / 127.5
      }

      tensor[outIdx] = sample(c0)
      tensor[plane + outIdx] = sample(c1)
      tensor[2 * plane + outIdx] = sample(c2)
    }
  }

  return tensor
}
