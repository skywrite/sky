import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import { assert, test } from '#test'
import { slideExamplesTool } from './slideExamples.ts'

test('the slide example index is optional and only admits named library PNGs', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-slide-index-'))
  try {
    const index = path.join(dir, 'slide-examples.json')
    const logs: string[] = []
    const tool = slideExamplesTool({ DIR_AI: dir, DIR_FILES: dir }, (line) => logs.push(line))
    const missing = await tool.loadIndex()
    const quiet = !logs.length
    await writeFile(index, '{')
    const invalid = await tool.loadIndex()
    await writeFile(
      index,
      JSON.stringify({
        'two-bars': 'library/Atlas/trial.png',
        other: 'people/atlas.png',
        traversal: 'library/../other.png',
        absolute: '/library/other.png',
        'add instructions': 'library/Atlas/trial.png',
        text: 'library/Atlas/trial.md',
      }),
    )
    const listed = await tool.loadIndex()
    const guessed = await tool.execute({ ids: ['library/Atlas/trial.png'] })
    assert({
      given: 'a fresh install, broken index, mixed valid and invalid entries, and a model-supplied path',
      should: 'stay quiet without an index, explain bad configuration and accept only curated technique IDs',
      actual: [missing, quiet, invalid, listed, logs.length, typeof guessed === 'string'],
      expected: [[], true, [], ['two-bars'], 2, true],
    })
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
})

test('unavailable images never reach the model or interrupt the mission', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-slide-images-'))
  try {
    await mkdir(path.join(dir, 'library'))
    const outside = path.join(dir, 'outside.png')
    await sharp({ create: { width: 4, height: 4, channels: 3, background: '#456789' } })
      .png()
      .toFile(outside)
    await symlink(outside, path.join(dir, 'library/linked.png'))
    await writeFile(path.join(dir, 'library/broken.png'), 'Some unrelated text')
    await writeFile(
      path.join(dir, 'slide-examples.json'),
      JSON.stringify({
        linked: 'library/linked.png',
        broken: 'library/broken.png',
        missing: 'library/missing.png',
      }),
    )
    const tool = slideExamplesTool({ DIR_AI: dir, DIR_FILES: dir }, () => {})
    const ids = await tool.loadIndex()
    const [selection, excess] = await Promise.all([tool.execute({ ids }), tool.execute({ ids: ['linked'] })])
    const result = tool.toModelOutput({ output: selection })
    assert({
      given: 'a link outside the library, a non-image, a missing file and an extra parallel request',
      should: 'return only fallback guidance, conceal paths and enforce the mission budget across calls',
      actual: [
        result.type === 'content' && result.value.map((part) => part.type),
        JSON.stringify(result).includes('library/'),
        typeof excess === 'string',
      ],
      expected: [['text', 'text', 'text'], false, true],
    })
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
})
