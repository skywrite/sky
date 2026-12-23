import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { referenceDir, ReferenceStore } from './store.ts'

const DECK = { kind: 'url', url: 'https://docs.google.com/presentation/d/atlas-deck/edit' } as const
const NOTE = { kind: 'note', path: 'library/travel/Checklist.md' } as const

async function withStore(run: (store: ReferenceStore, tick: (at: number) => void) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-reference-store-'))
  let now = 100
  const store = new ReferenceStore(
    referenceDir(root),
    () => '2026-12-06_084233',
    () => now,
  )
  try {
    await run(store, (at) => (now = at))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('reference files are read back with the one kept or used last first', () =>
  withStore(async (store, tick) => {
    const deck = await store.add({ title: 'Atlas board deck', subject: 'Board', source: DECK })
    tick(200)
    const note = await store.add({ title: 'Travel checklist', subject: '', source: NOTE })
    const kept = (await store.list()).map((record) => record.title)
    tick(300)
    await store.use([deck.id])
    assert({
      given: 'a deck, then a note, then the deck used in a chat',
      should: 'list the note first until the deck is used',
      actual: [kept, (await store.list()).map((record) => record.title), (await store.read(note.id))?.source],
      expected: [['Travel checklist', 'Atlas board deck'], ['Atlas board deck', 'Travel checklist'], NOTE],
    })
  }))

test('a subject can be changed, and a removed record can be put back', () =>
  withStore(async (store) => {
    const deck = await store.add({ title: 'Atlas board deck', subject: '', source: DECK })
    const moved = await store.update(deck.id, { subject: 'Launch meetings' })
    const removed = await store.remove(deck.id)
    const empty = await store.list()
    const restored = await store.restore(deck.id)
    assert({
      given: 'a deck filed under a subject, removed, then restored',
      should: 'come back whole, with the subject it had',
      actual: [moved, removed, empty, restored, (await store.list()).map((record) => record.subject)],
      expected: [true, true, [], true, ['Launch meetings']],
    })
  }))

test('what is not a record is passed over, and an id cannot leave the folder', () =>
  withStore(async (store) => {
    await store.add({ title: 'Atlas board deck', subject: '', source: DECK })
    await writeFile(path.join(store.dir, 'half.json'), '{')
    await writeFile(path.join(store.dir, 'other.json'), '{"id":"other"}')
    assert({
      given: 'a half-written file, a foreign one, and ids that name another folder or nothing',
      should: 'list the one record and change nothing else',
      actual: [
        (await store.list()).length,
        await store.read('../store'),
        await store.update('missing', { subject: 'Board' }),
        await store.remove('../half'),
        (await readdir(store.dir)).filter((name) => name.endsWith('.json')).length,
      ],
      expected: [1, null, false, false, 3],
    })
  }))
