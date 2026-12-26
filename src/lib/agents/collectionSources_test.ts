import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import {
  changedDocuments,
  clearCollectionSourcesCache,
  collectionSources,
  collectionSourcesCacheStats,
  readShared,
  receivedIndex,
} from './collectionSources.ts'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

async function fixture() {
  clearCollectionSourcesCache()
  const root = await mkdtemp(path.join(tmpdir(), 'sky-collection-sources-'))
  const base = path.join(root, 'book')
  const state = path.join(root, 'state')
  const sharedDir = path.join(base, 'library', 'Shared')
  const indexFile = receivedIndex(state)
  await mkdir(sharedDir, { recursive: true })
  await mkdir(path.dirname(indexFile), { recursive: true })

  const put = async (file: string, content: string, id = 'a'.repeat(64), title = 'Atlas brief') => {
    const target = path.join(sharedDir, file)
    await writeFile(target, content)
    const fp = sha(content)
    await writeFile(indexFile, JSON.stringify([{ id, revision: fp, title, file, fingerprint: fp, attachments: [] }]))
    return { target, fp, sourceId: 'shared-' + id.slice(0, 16) }
  }

  return {
    root,
    base,
    state,
    sharedDir,
    indexFile,
    put,
    close: async () => {
      clearCollectionSourcesCache()
      await rm(root, { recursive: true, force: true })
    },
  }
}

test('collectionSources caches unchanged verified deliveries and avoids re-reading across repeated lookups', async () => {
  const f = await fixture()
  try {
    const content = 'Atlas launch schedule confirmed for April with Jane Doe.'
    const { fp, sourceId } = await f.put('2026-01-12_Atlas.md', content)

    const first = await changedDocuments(f.base, f.state, {})
    const stats1 = collectionSourcesCacheStats()
    const second = await collectionSources(f.base, f.state, 'Atlas launch schedule')
    const stats2 = collectionSourcesCacheStats()
    const third = await readShared(f.base, f.state, sourceId, fp, 0)
    const stats3 = collectionSourcesCacheStats()

    assert({
      given: 'one unchanged shared delivery read by changedDocuments, collectionSources and readShared',
      should: 'read and hash the file once and serve subsequent lookups from cache',
      actual: [first.length, second.length, third?.content, stats1, stats2, stats3],
      expected: [
        1,
        1,
        content,
        { hits: 0, misses: 1, entries: 1 },
        { hits: 1, misses: 1, entries: 1 },
        { hits: 2, misses: 1, entries: 1 },
      ],
    })
  } finally {
    await f.close()
  }
})

test('collectionSources invalidates cached reads on tampering, atomic replacement, symlinks, fingerprint changes and deletion', async () => {
  const f = await fixture()
  try {
    const original = 'Atlas spec v1: twelve meters.'
    const tamperedSameLen = 'Atlas spec v1: ninety meters.'
    const { target, fp, sourceId } = await f.put('2026-01-12_Spec.md', original)

    const initial = await collectionSources(f.base, f.state, 'Atlas spec')
    const afterInitial = collectionSourcesCacheStats()

    // 1. In-place tampering with same byte length must miss cache and reject.
    await writeFile(target, tamperedSameLen)
    const afterTamper = await collectionSources(f.base, f.state, 'Atlas spec')
    const afterTamperStats = collectionSourcesCacheStats()

    // Restore valid content via atomic rename (new inode) and verify fresh acceptance.
    const staged = path.join(f.root, 'staged.md')
    await writeFile(staged, original)
    await rename(staged, target)
    const afterRestore = await readShared(f.base, f.state, sourceId, fp, 0)

    // 2. Replacing with a symlink pointing to an external file with identical bytes must fail realpath check.
    const external = path.join(f.root, 'external.md')
    await writeFile(external, original)
    await unlink(target)
    await symlink(external, target)
    const afterSymlink = await collectionSources(f.base, f.state, 'Atlas spec')
    const statsAfterSymlink = collectionSourcesCacheStats()

    // 3. Restore real file, then update received.json fingerprint without updating file -> must reject.
    await unlink(target)
    await writeFile(target, original)
    const validAgain = await collectionSources(f.base, f.state, 'Atlas spec')
    await writeFile(
      f.indexFile,
      JSON.stringify([
        {
          id: 'a'.repeat(64),
          revision: sha('other'),
          title: 'Atlas brief',
          file: '2026-01-12_Spec.md',
          fingerprint: sha('other'),
          attachments: [],
        },
      ]),
    )
    const afterFingerprintChange = await collectionSources(f.base, f.state, 'Atlas spec')

    // 4. Deleting the file evicts the entry and rejects reads.
    await unlink(target)
    const afterDelete = await changedDocuments(f.base, f.state, {})

    assert({
      given: 'tampered content, atomic replacement, symlink swap, fingerprint change and deletion',
      should: 'always re-verify realpath and stat so untrusted changes invalidate cache immediately',
      actual: [
        initial.length,
        afterInitial.misses,
        afterTamper.length,
        afterTamperStats.misses > afterInitial.misses,
        afterRestore?.content,
        afterSymlink.length,
        statsAfterSymlink.entries,
        validAgain.length,
        afterFingerprintChange.length,
        afterDelete.length,
      ],
      expected: [1, 1, 0, true, original, 0, 0, 1, 0, 0],
    })
  } finally {
    await f.close()
  }
})
