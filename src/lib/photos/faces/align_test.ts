import { assert, test } from '#test'
import {
  ALIGNED_FACE_SIZE,
  alignFaceToTensor,
  ARCFACE_REF_LANDMARKS,
  estimateSimilarityTransform,
  invertSimilarityTransform,
} from './align.ts'

test('estimateSimilarityTransform recovers scale, rotation, and translation and inverts accurately', () => {
  const scale = 2.5
  const angle = Math.PI / 12
  const ca = Math.cos(angle) * scale
  const sa = Math.sin(angle) * scale
  const tx = 140
  const ty = 85

  // Build synthetic source landmarks by transforming the ArcFace reference points.
  const src = ARCFACE_REF_LANDMARKS.map((p) => ({
    x: ca * p.x - sa * p.y + tx,
    y: sa * p.x + ca * p.y + ty,
  }))

  const forward = estimateSimilarityTransform(src, ARCFACE_REF_LANDMARKS)
  const inv = invertSimilarityTransform(forward)

  let maxForwardErr = 0
  let maxRoundTripErr = 0
  for (let i = 0; i < src.length; i++) {
    const s = src[i]!
    const d = ARCFACE_REF_LANDMARKS[i]!
    const fx = forward.a * s.x - forward.b * s.y + forward.tx
    const fy = forward.b * s.x + forward.a * s.y + forward.ty
    maxForwardErr = Math.max(maxForwardErr, Math.hypot(fx - d.x, fy - d.y))

    const rx = inv.a * fx - inv.b * fy + inv.tx
    const ry = inv.b * fx + inv.a * fy + inv.ty
    maxRoundTripErr = Math.max(maxRoundTripErr, Math.hypot(rx - s.x, ry - s.y))
  }

  assert({
    given: '5-point landmarks rotated, scaled, and translated from the ArcFace reference template',
    should: 'recover the similarity transform and its inverse to sub-pixel precision',
    actual: [maxForwardErr < 1e-5, maxRoundTripErr < 1e-5],
    expected: [true, true],
  })
})

test('alignFaceToTensor maps RGB and BGR channels to normalized [-1, 1] NCHW layout', () => {
  const width = ALIGNED_FACE_SIZE
  const height = ALIGNED_FACE_SIZE
  const rgb = new Uint8Array(width * height * 3)
  // Fill uniform pixel: R=255 (+1.0), G=127.5 (~0.0), B=0 (-1.0)
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = 255
    rgb[i * 3 + 1] = 128
    rgb[i * 3 + 2] = 0
  }

  const rgbTensor = alignFaceToTensor(rgb, width, height, ARCFACE_REF_LANDMARKS, 'rgb')
  const bgrTensor = alignFaceToTensor(rgb, width, height, ARCFACE_REF_LANDMARKS, 'bgr')
  const plane = ALIGNED_FACE_SIZE * ALIGNED_FACE_SIZE
  const center = 56 * ALIGNED_FACE_SIZE + 56

  assert({
    given: 'a uniform RGB buffer aligned with identity landmarks',
    should: 'produce [3*112*112] tensors with RGB and BGR planes ordered and normalized to [-1, 1]',
    actual: [
      rgbTensor.length,
      Math.round(rgbTensor[center]!),
      Math.round(rgbTensor[2 * plane + center]!),
      Math.round(bgrTensor[center]!),
      Math.round(bgrTensor[2 * plane + center]!),
    ],
    expected: [3 * plane, 1, -1, -1, 1],
  })
})
