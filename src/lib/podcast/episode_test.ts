import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { type Compress, makePodcast } from './episode.ts'
import { parsePodcastScript } from './script.ts'
import type { SpeakPart } from './speak.ts'
import { type Pcm, readWav } from './wav.ts'

const RATE = 1000

/** Sound of this many seconds; every sample holds `value`, so a test can tell the parts apart. */
function tone(seconds: number, value: number): Pcm {
  const bytes = new Uint8Array(Math.round(seconds * RATE) * 2)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < bytes.length / 2; index++) view.setInt16(index * 2, value, true)
  return { bytes, rate: RATE }
}

const THREE_PARTS = parsePodcastScript(
  ['# Atlas', 'A: One.', 'B: Two.', '# Hiring', 'A: Three.', '# Budget', 'B: Four.', 'A: Five.'].join('\n'),
)

/** A stand-in for the voice model: a second of sound per turn, marked with the turn count. */
const speakTurns: SpeakPart = async (turns) => tone(turns.length, turns.length)

/** A stand-in for the converter: the "smaller copy" is the recording's bytes with a mark in front. */
const fakeM4a: Compress = async (wav, target) => {
  await writeFile(target, Buffer.concat([Buffer.from('M4A:'), await readFile(wav)]))
  return true
}
const noConverter: Compress = async () => false

async function inFolder(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-podcast-test-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('podcast episode - each part is recorded once and joined in the script’s order', async () => {
  await inFolder(async (dir) => {
    const heard: string[] = []
    const progress: string[] = []
    const episode = await makePodcast(THREE_PARTS, {
      dir,
      stem: '2031-03-16_091400_Atlas-in-review',
      compress: fakeM4a,
      speak: async (turns) => {
        heard.push(turns.map((turn) => turn.text).join(' '))
        return speakTurns(turns)
      },
      onPart: (done, total) => progress.push(`${done}/${total}`),
    })
    assert({
      given: 'a script in three parts',
      should: 'send each part to the voice once',
      actual: heard.toSorted(),
      expected: ['Four. Five.', 'One. Two.', 'Three.'],
    })
    assert({
      given: 'parts of 2 s, 1 s and 2 s',
      should: 'give the length with the two silences, and where each part starts',
      actual: { seconds: episode.seconds, parts: episode.parts },
      expected: {
        seconds: 6,
        parts: [
          { title: 'Atlas', start: 0 },
          { title: 'Hiring', start: 2.5 },
          { title: 'Budget', start: 4 },
        ],
      },
    })
    assert({
      given: 'a converter at hand',
      should: 'save the smaller copy under the given name and leave nothing else in the folder',
      actual: [path.basename(episode.path), await readdir(dir)],
      expected: ['2031-03-16_091400_Atlas-in-review.m4a', ['2031-03-16_091400_Atlas-in-review.m4a']],
    })
    assert({
      given: 'each part finishing',
      should: 'report how many are done',
      actual: progress,
      expected: ['1/3', '2/3', '3/3'],
    })
    const joined = readWav((await readFile(episode.path)).subarray(4))
    const sample = (second: number) =>
      new DataView(joined.bytes.buffer, joined.bytes.byteOffset, joined.bytes.byteLength).getInt16(
        Math.round(second * RATE) * 2,
        true,
      )
    assert({
      given: 'the saved sound at a moment inside each part and each silence',
      should: 'hold the parts in the script’s order, whatever order they came back in',
      actual: [0.1, 2.2, 2.6, 3.7, 4.1].map(sample),
      expected: [2, 0, 1, 0, 2],
    })
  })
})

test('podcast episode - a script with no headings is one recording with no parts to list', async () => {
  await inFolder(async (dir) => {
    const episode = await makePodcast(parsePodcastScript('A: One.\nB: Two.\nA: Three.'), {
      dir,
      stem: 'Short',
      compress: fakeM4a,
      speak: speakTurns,
    })
    assert({
      given: 'three turns and no heading',
      should: 'run the one recording’s length and name no parts',
      actual: { seconds: episode.seconds, parts: episode.parts },
      expected: { seconds: 3, parts: [] },
    })
  })
})

test('podcast episode - a file already there is never replaced', async () => {
  await inFolder(async (dir) => {
    await writeFile(path.join(dir, 'Atlas.m4a'), 'the first episode')
    const episode = await makePodcast(THREE_PARTS, { dir, stem: 'Atlas', compress: fakeM4a, speak: speakTurns })
    assert({
      given: 'a folder that already holds an episode of that name',
      should: 'save beside it under the next name',
      actual: [path.basename(episode.path), await readFile(path.join(dir, 'Atlas.m4a'), 'utf8')],
      expected: ['Atlas-2.m4a', 'the first episode'],
    })
  })
})

test('podcast episode - with no converter the recording itself is the episode', async () => {
  await inFolder(async (dir) => {
    const episode = await makePodcast(THREE_PARTS, { dir, stem: 'Atlas', compress: noConverter, speak: speakTurns })
    assert({
      given: 'a converter that could not make the smaller copy',
      should: 'save the recording as a WAV and leave no empty file behind',
      actual: await readdir(dir),
      expected: ['Atlas.wav'],
    })
    assert({
      given: 'that WAV',
      should: 'be the whole joined episode',
      actual: [path.basename(episode.path), readWav(await readFile(episode.path)).bytes.length / 2 / RATE],
      expected: ['Atlas.wav', 6],
    })
  })
})

test('podcast episode - a part that fails stops the rest and is named', async () => {
  await inFolder(async (dir) => {
    let message = ''
    const stopped: boolean[] = []
    try {
      await makePodcast(THREE_PARTS, {
        dir,
        stem: 'Atlas',
        compress: fakeM4a,
        speak: async (turns, signal) => {
          if (turns[0]!.text === 'Three.') throw new Error('the key is not valid')
          await new Promise<void>((resolve) => {
            signal?.addEventListener('abort', () => resolve(), { once: true })
          })
          stopped.push(signal?.aborted ?? false)
          throw new Error('stopped')
        },
      })
    } catch (error) {
      message = (error as Error).message
    }
    assert({
      given: 'the second of three parts refused by the voice model',
      should: 'say which part and why, in the model’s own words',
      actual: message,
      expected: 'Part 2 of 3 ("Hiring") could not be recorded: the key is not valid',
    })
    assert({
      given: 'the other parts still being recorded',
      should: 'stop them',
      actual: stopped,
      expected: [true, true],
    })
    assert({
      given: 'the failed episode',
      should: 'save nothing',
      actual: await readdir(dir),
      expected: [],
    })
  })
})

test('podcast episode - a stop from the person ends the recording with nothing saved', async () => {
  await inFolder(async (dir) => {
    const stop = new AbortController()
    let name = ''
    try {
      await makePodcast(THREE_PARTS, {
        dir,
        stem: 'Atlas',
        compress: fakeM4a,
        signal: stop.signal,
        speak: async (_turns, signal) => {
          stop.abort()
          signal?.throwIfAborted()
          return tone(1, 1)
        },
      })
    } catch (error) {
      name = (error as Error).name
    }
    assert({
      given: 'a stop while the first parts are being recorded',
      should: 'end as a stop, not as a failed part, and save nothing',
      actual: [name, await readdir(dir)],
      expected: ['AbortError', []],
    })
  })
})

test('podcast episode - a long script is recorded a few parts at a time', async () => {
  await inFolder(async (dir) => {
    const script = parsePodcastScript(
      Array.from({ length: 8 }, (_, index) => `# Part ${index + 1}\nA: Line ${index + 1}.`).join('\n'),
    )
    let atOnce = 0
    let most = 0
    await makePodcast(script, {
      dir,
      stem: 'Long',
      compress: fakeM4a,
      speak: async (turns) => {
        most = Math.max(most, ++atOnce)
        await new Promise((resolve) => setTimeout(resolve, 5))
        atOnce--
        return speakTurns(turns)
      },
    })
    assert({
      given: 'eight parts',
      should: 'never have more than three being recorded at once',
      actual: most,
      expected: 3,
    })
  })
})

test('podcast episode - chosen host voices are passed consistently to every part', async () => {
  await inFolder(async (dir) => {
    const seen: string[] = []
    await makePodcast(THREE_PARTS, {
      dir,
      stem: 'Atlas',
      compress: fakeM4a,
      voices: { A: 'Kore', B: 'Puck' },
      speak: async (turns, _signal, voices) => {
        seen.push(`${voices?.A}+${voices?.B}`)
        return speakTurns(turns)
      },
    })
    assert({
      given: 'three parts recorded with explicit host voices',
      should: 'send the same Host A and Host B voices to every part',
      actual: seen,
      expected: ['Kore+Puck', 'Kore+Puck', 'Kore+Puck'],
    })
  })
})
