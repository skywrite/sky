import { assert, test } from '#test'
import { joinPcm, type Pcm, readWav, secondsOf, writeWav } from './wav.ts'

/** Sound of this many samples, each holding `value`. */
function tone(samples: number, value: number, rate = 1000): Pcm {
  const bytes = new Uint8Array(samples * 2)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < samples; index++) view.setInt16(index * 2, value, true)
  return { bytes, rate }
}

const sampleAt = (pcm: Pcm, index: number) =>
  new DataView(pcm.bytes.buffer, pcm.bytes.byteOffset, pcm.bytes.byteLength).getInt16(index * 2, true)

/** Why a file is refused, or '' when it is read. */
function refusal(wav: Uint8Array): string {
  try {
    readWav(wav)
    return ''
  } catch (error) {
    return (error as Error).message
  }
}

test('podcast wav - sound written as a file reads back the same', () => {
  const pcm = tone(1500, 1234, 24_000)
  const read = readWav(writeWav(pcm))
  assert({
    given: '1,500 samples written and read',
    should: 'keep its rate, its length and its samples',
    actual: [read.rate, read.bytes.length, sampleAt(read, 0), sampleAt(read, 1499)],
    expected: [24_000, 3000, 1234, 1234],
  })
  assert({
    given: 'its length',
    should: 'be counted from the samples',
    actual: secondsOf(read),
    expected: 0.0625,
  })
})

test('podcast wav - a file with other chunks, or one written as it streamed, is still read', () => {
  const plain = writeWav(tone(4, 7))
  // A LIST chunk of odd length before the sound, padded to an even length as the format asks.
  const list = new Uint8Array([...new TextEncoder().encode('LIST'), 3, 0, 0, 0, 1, 2, 3, 0])
  const withList = new Uint8Array([...plain.subarray(0, 36), ...list, ...plain.subarray(36)])
  assert({
    given: 'a chunk the reader has no use for before the sound',
    should: 'step over it',
    actual: readWav(withList).bytes.length,
    expected: 8,
  })
  const streamed = plain.slice()
  new DataView(streamed.buffer).setUint32(40, 0xffffffff, true)
  assert({
    given: 'a sound chunk that claims more than the file holds',
    should: 'read what is there',
    actual: readWav(streamed).bytes.length,
    expected: 8,
  })
})

test('podcast wav - sound in a shape that cannot be joined is refused by name', () => {
  const stereo = writeWav(tone(4, 7))
  new DataView(stereo.buffer).setUint16(22, 2, true)
  assert({
    given: 'two channels',
    should: 'say what it is and what was wanted',
    actual: refusal(stereo),
    expected: 'a WAV of format 1 with 2 channel(s) at 16 bits, not 16-bit mono',
  })
  assert({
    given: 'bytes that are no WAV file',
    should: 'say so',
    actual: refusal(new TextEncoder().encode('ID3 this is something else')),
    expected: 'not a WAV file',
  })
  assert({
    given: 'a header with no sound after it',
    should: 'say so',
    actual: refusal(writeWav(tone(4, 7)).subarray(0, 36)),
    expected: 'a WAV file with no sound in it',
  })
})

test('podcast wav - pieces join end to end with silence between, and each start is exact', () => {
  const joined = joinPcm([tone(1000, 5), tone(500, 6), tone(250, 7)], 0.5)
  assert({
    given: 'pieces of 1 s, 0.5 s and 0.25 s with half a second between',
    should: 'start each where the last one and its silence end',
    actual: joined.starts,
    expected: [0, 1.5, 2.5],
  })
  assert({
    given: 'the joined sound',
    should: 'run the pieces and both silences',
    actual: secondsOf(joined.pcm),
    expected: 2.75,
  })
  assert({
    given: 'the samples at each start and in each silence',
    should: 'hold each piece in place and nothing between them',
    actual: [0, 999, 1000, 1499, 1500, 1999, 2000, 2499, 2500, 2749].map((index) => sampleAt(joined.pcm, index)),
    expected: [5, 5, 0, 0, 6, 6, 0, 0, 7, 7],
  })
  assert({
    given: 'one piece',
    should: 'come back as it is, with no silence added',
    actual: [joinPcm([tone(100, 5)], 0.5).starts, secondsOf(joinPcm([tone(100, 5)], 0.5).pcm)],
    expected: [[0], 0.1],
  })
})

test('podcast wav - sound recorded at different rates is not joined', () => {
  let message = ''
  try {
    joinPcm([tone(10, 1, 24_000), tone(10, 1, 48_000)], 0.5)
  } catch (error) {
    message = (error as Error).message
  }
  assert({
    given: 'two pieces at different rates',
    should: 'refuse rather than play one at the wrong speed',
    actual: message,
    expected: 'sound recorded at different rates',
  })
})
