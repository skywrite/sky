import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { podcastSampleWav, sampleCacheKey } from './sample.ts'
import type { PodcastSampleRequest } from './speak.ts'
import { writeWav } from './wav.ts'

const FAKE_WAV = writeWav({ bytes: new Uint8Array([1, 2, 3, 4]), rate: 24000 })

test('podcastSampleWav caches single and pair samples on disk and deduplicates concurrent calls', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-podcast-sample-test-'))
  try {
    let calls = 0
    const seen: PodcastSampleRequest[] = []
    const synthesize = async (request: PodcastSampleRequest) => {
      calls++
      seen.push(request)
      await new Promise((resolve) => setTimeout(resolve, 10))
      return FAKE_WAV
    }
    const [first, second] = await Promise.all([
      podcastSampleWav({ kind: 'voice', voice: 'Aoede' }, dir, synthesize),
      podcastSampleWav({ kind: 'voice', voice: 'Aoede' }, dir, synthesize),
    ])
    const cached = await podcastSampleWav({ kind: 'voice', voice: 'Aoede' }, dir, synthesize)
    const pair = await podcastSampleWav({ kind: 'pair', voices: { A: 'Aoede', B: 'Zubenelgenubi' } }, dir, synthesize)
    const pairCached = await podcastSampleWav(
      { kind: 'pair', voices: { A: 'Aoede', B: 'Zubenelgenubi' } },
      dir,
      synthesize,
    )
    const swapped = await podcastSampleWav(
      { kind: 'pair', voices: { A: 'Zubenelgenubi', B: 'Aoede' } },
      dir,
      synthesize,
    )
    assert({
      given: 'concurrent single-voice requests, cached repeats, and two host pairs in opposite orders',
      should: 'synthesize once per unique request, reuse cached WAV bytes, and distinguish swapped host pairs',
      actual: [
        calls,
        seen.map((req) => (req.kind === 'voice' ? req.voice : `${req.voices.A}+${req.voices.B}`)),
        first.length === FAKE_WAV.length,
        second.length === FAKE_WAV.length,
        cached.length === FAKE_WAV.length,
        pair.length === FAKE_WAV.length,
        pairCached.length === FAKE_WAV.length,
        swapped.length === FAKE_WAV.length,
        sampleCacheKey({ kind: 'pair', voices: { A: 'Aoede', B: 'Zubenelgenubi' } }) !==
          sampleCacheKey({ kind: 'pair', voices: { A: 'Zubenelgenubi', B: 'Aoede' } }),
        (await readdir(dir)).length,
      ],
      expected: [
        3,
        ['Aoede', 'Aoede+Zubenelgenubi', 'Zubenelgenubi+Aoede'],
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        3,
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
