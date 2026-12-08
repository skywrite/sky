/** Sound as the voice model returns it: 16-bit samples on one channel. */
export interface Pcm {
  /** Little-endian 16-bit samples */
  bytes: Uint8Array
  /** Samples per second */
  rate: number
}

const HEADER_BYTES = 44
const BYTES_A_SAMPLE = 2

const tag = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))

export function secondsOf(pcm: Pcm): number {
  return pcm.bytes.length / BYTES_A_SAMPLE / pcm.rate
}

/**
 * The samples inside a WAV file. Only the one shape the voice model sends is read: plain 16-bit
 * sound on one channel. Anything else is refused by name, since joining it would give noise.
 */
export function readWav(wav: Uint8Array): Pcm {
  if (wav.length < 12 || tag(wav, 0) !== 'RIFF' || tag(wav, 8) !== 'WAVE') throw new Error('not a WAV file')
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  let rate = 0
  for (let at = 12; at + 8 <= wav.length;) {
    const size = view.getUint32(at + 4, true)
    const body = at + 8
    if (tag(wav, at) === 'fmt ') {
      if (body + 16 > wav.length) break
      const format = view.getUint16(body, true)
      const channels = view.getUint16(body + 2, true)
      const bits = view.getUint16(body + 14, true)
      if (format !== 1 || channels !== 1 || bits !== 16) {
        throw new Error(`a WAV of format ${format} with ${channels} channel(s) at ${bits} bits, not 16-bit mono`)
      }
      rate = view.getUint32(body + 4, true)
    }
    if (tag(wav, at) === 'data') {
      if (!rate) break
      // A file written as it streams can claim more sound than it holds: what is there is the sound.
      const end = Math.min(wav.length, body + size)
      const whole = end - ((end - body) % BYTES_A_SAMPLE)
      return { bytes: wav.subarray(body, whole), rate }
    }
    // Chunks are padded to an even length.
    at = body + size + (size % 2)
  }
  throw new Error('a WAV file with no sound in it')
}

/** A WAV file holding these samples. */
export function writeWav(pcm: Pcm): Uint8Array {
  const size = pcm.bytes.length
  const wav = new Uint8Array(HEADER_BYTES + size)
  const view = new DataView(wav.buffer)
  const ascii = (at: number, text: string) => {
    for (let index = 0; index < text.length; index++) wav[at + index] = text.charCodeAt(index)
  }
  ascii(0, 'RIFF')
  view.setUint32(4, HEADER_BYTES - 8 + size, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, pcm.rate, true)
  view.setUint32(28, pcm.rate * BYTES_A_SAMPLE, true)
  view.setUint16(32, BYTES_A_SAMPLE, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, size, true)
  wav.set(pcm.bytes, HEADER_BYTES)
  return wav
}

/**
 * Pieces of sound end to end with a silence between each, and the second at which each piece
 * starts. The starts are exact: they are counted in samples, not estimated from the words.
 */
export function joinPcm(pieces: Pcm[], gapSeconds: number): { pcm: Pcm; starts: number[] } {
  const rate = pieces[0]?.rate ?? 0
  if (!rate) throw new Error('no sound to join')
  if (pieces.some((piece) => piece.rate !== rate)) throw new Error('sound recorded at different rates')
  const gap = Math.round(rate * gapSeconds) * BYTES_A_SAMPLE
  const size = pieces.reduce((sum, piece) => sum + piece.bytes.length, 0) + gap * (pieces.length - 1)
  const bytes = new Uint8Array(size)
  const starts: number[] = []
  let at = 0
  for (const [index, piece] of pieces.entries()) {
    // The gap is left as it was made: zeros are silence.
    if (index > 0) at += gap
    starts.push(at / BYTES_A_SAMPLE / rate)
    bytes.set(piece.bytes, at)
    at += piece.bytes.length
  }
  return { pcm: { bytes, rate }, starts }
}
