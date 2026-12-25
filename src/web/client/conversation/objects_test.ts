import { assert, test } from '#test'
import { objectKey, objectTimeline, type ObjectVersion } from './objects.ts'

test('object ownership follows the latest eligible revision within the displayed conversation', () => {
  const writing = { kind: 'writing', id: 'one' } as const
  const search = { kind: 'collection', id: 'one' } as const
  const versions: ObjectVersion[] = [
    { ...writing, at: -1, snapshot: 'first', editor: 'edit first' },
    { ...search, at: 1, editor: 'refine' },
    { ...writing, at: 3, snapshot: 'second', editor: 'edit second' },
    { ...writing, at: 1, snapshot: 'quoted' },
    { ...writing, at: 5, snapshot: 'reference' },
  ]
  const replies = objectTimeline(versions)
  const shortened = objectTimeline(versions.filter((v) => v.at < 3))
  assert({
    given: 'two types with the same local id, out-of-order versions and a later read-only reference',
    should: 'keep the original snapshots, resolve one live editor per object and restore it when a turn goes away',
    actual: [
      replies.get(-1)?.items.get(objectKey(writing)),
      replies.get(1)?.items.get(objectKey(writing)),
      replies.get(1)?.items.get(objectKey(search)),
      replies.get(3)?.items.get(objectKey(writing)),
      replies.get(5)?.items.get(objectKey(writing)),
      shortened.get(-1)?.items.get(objectKey(writing)),
    ],
    expected: ['first', 'quoted', 'refine', 'edit second', 'reference', 'edit first'],
  })
})
