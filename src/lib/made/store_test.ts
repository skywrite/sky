import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { madeSlug, MadeStore } from './store.ts'
import type { MadeRecord } from './types.ts'

const pdf = (title: string): Omit<MadeRecord, 'schema' | 'id'> => ({
  kind: 'pdf',
  title,
  action: 'created',
  created: '2026-12-06 08:42',
  at: 1,
  ask: 'turn the Q4 numbers into a one-pager for the board',
  thread: 'thread-1',
  paths: ['/Users/jane/Desktop/atlas-board-one-pager.pdf'],
  tool: 'markdown_pdf',
})

test('a record is kept under a readable name no other record has', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-store-'))
  try {
    const store = new MadeStore(path.join(root, 'made'), () => '2026-12-06_084233')
    const first = await store.add(pdf('Atlas board one-pager'))
    const second = await store.add(pdf('Atlas board one-pager'))
    const third = await store.add(pdf('ATLAS BOARD ONE-PAGER'))
    assert({
      given: 'three makes in one second, two with the same title and one differing only in case',
      should: 'name the first by the time and title, and number the others whatever the case',
      actual: [first.id, second.id, third.id],
      expected: [
        '2026-12-06_084233_Atlas-board-one-pager',
        '2026-12-06_084233_Atlas-board-one-pager-2',
        '2026-12-06_084233_ATLAS-BOARD-ONE-PAGER-3',
      ],
    })

    await writeFile(path.join(root, 'made', 'notes.json'), '{"not":"a record"}')
    await writeFile(path.join(root, 'made', 'half.json'), '{')
    const reader = new MadeStore(path.join(root, 'made'))
    assert({
      given: 'another reader over the same folder, which also holds two files that are not records',
      should: 'read the three records back whole and pass over the rest',
      actual: (await reader.list()).map((record) => record.id).sort(),
      expected: [first.id, second.id, third.id].sort(),
    })

    const fourth = await store.add({ ...pdf('Northwind contract summary'), at: 2 })
    assert({
      given: 'a record added after the reader first read',
      should: 'show in its next reading',
      actual: (await reader.list()).some((record) => record.id === fourth.id),
      expected: true,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a store with no folder yet holds nothing, and a title of symbols still gets a name', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-store-'))
  try {
    assert({
      given: 'a folder that was never made, and a title with nothing to slug',
      should: 'list nothing and fall back to a plain name',
      actual: [await new MadeStore(path.join(root, 'absent')).list(), madeSlug('!!!')],
      expected: [[], 'Made'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a podcast record keeps its length and its parts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-store-'))
  try {
    const store = new MadeStore(path.join(root, 'made'), () => '2026-12-06_091400')
    await store.add({
      kind: 'podcast',
      title: 'Week 49 in review',
      action: 'created',
      created: '2026-12-06 09:14',
      at: 1,
      paths: ['/Users/jane/Desktop/2026-12-06_091400_Week-49-in-review.m4a'],
      seconds: 542.3,
      parts: [
        { title: 'The week in one line', start: 0 },
        { title: 'What slipped', start: 330.5 },
      ],
      tool: 'ai_podcast',
    })
    const [read] = await new MadeStore(path.join(root, 'made')).list()
    assert({
      given: 'a podcast record read back by another reader',
      should: 'still be a podcast with its seconds and its parts',
      actual: [read?.kind, read?.seconds, read?.parts],
      expected: [
        'podcast',
        542.3,
        [
          { title: 'The week in one line', start: 0 },
          { title: 'What slipped', start: 330.5 },
        ],
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
