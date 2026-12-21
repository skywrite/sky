import { assert, test } from '#test'
import { scoresFrom } from '../vocabulary/mod.ts'
import { createCatalog, matches } from './catalog.ts'
import { candidates } from './discovery.ts'
import { fixture, first, second, handbook } from './fixture.ts'
import { interpret } from './interpret.ts'
import { blank } from './types.ts'

test('Scored local discovery resolves aliases without disclosing the directory or silently adding related documents', async () => {
  const f = await fixture()
  try {
    const { owner } = f
    await owner.put('people/Jane-Doe.md', '---\nname: Jane Doe\naliases: [Jay]\n---\n\nPersonal text')
    await owner.put('people/Jane-Reed.md', '---\nname: Jane Reed\naliases: [Jay]\n---\n\nOther text')
    await owner.put('orgs/Atlas.md', '---\nname: Atlas Studio\n---\n\nStudio')
    await owner.put(
      'time/2031/W03/01-16/messages/Atlas.md',
      '---\nmedium: Slack\nto: "#atlas"\nsummary: Launch\nproject: Atlas\ntags: [Atlas/Design, Atlas/Engineering]\n---\n\nUpdate',
    )
    await owner.put(handbook, '---\ntitle: Atlas handbook\n---\n\nA passing mention')
    const all = await createCatalog(owner.store, owner.base, owner.roots, owner.data)()
    const scores = () =>
      scoresFrom(
        ['Jane Doe', 'Jane Reed'].map((name, i) => ({
          name,
          score: 30 - i * 29,
          interactionCount: 1,
          lastInteraction: null,
        })),
        [{ name: 'Atlas Studio', score: 23, interactionCount: 1, lastInteraction: null }],
        ['Atlas/Design', 'Atlas/Engineering'].map((name, i) => ({ name, score: 50 * i, fileCount: 1, lastSeen: null })),
      )
    const context = candidates(all.sources, 'meetings with Jay', scores)
    const result = await interpret(
      'meetings with Jay',
      new AbortController().signal,
      async (_, __, hints) => {
        const key = hints?.find((h) => h.kind === 'person')?.key
        return '{meetings(where:{whoContains:"' + key + '"}){path}}'
      },
      context,
    )
    if (!result) throw new Error('Alias was not resolved')
    const hits = await matches(all, { ...blank, rules: [result.rule] }, '', 50)
    const other = candidates(all.sources, 'Atlas meetings', scores)
    const terms = other.hints.map((h) => h.kind)
    const related = await matches(all, { ...blank, rules: [['series', 'Atlas Call']] }, '', 50)
    assert({
      given: 'equal aliases, scored tags, a meeting series and a passing mention',
      should: 'rank by interaction, use canonical fields, limit hints and keep supporting material optional',
      actual: [
        JSON.stringify(context.hints).includes('Jane'),
        result.rule[2].includes('Jane Doe'),
        hits.rows.map((d) => d.id).sort(),
        other.keys.get(other.hints.find((h) => h.kind === 'tag')!.key),
        [...new Set(terms)].sort(),
        related.count,
        related.related?.some((d) => d.id === handbook),
        related.rows.every((d) => !!d.reason),
      ],
      expected: [
        false,
        true,
        [first, second].sort(),
        'Atlas/Engineering',
        ['channel', 'organization', 'project', 'series', 'tag'],
        2,
        true,
        true,
      ],
    })
  } finally {
    await f.close()
  }
})

test('Repeated paths, exact copies and successive amendments are distinguishable', async () => {
  const f = await fixture()
  try {
    const body = '---\ntitle: Atlas addendum\nversion: A\n---\n\nEarly notice'
    await f.owner.put('library/Terms.md', body)
    await f.owner.put('library/Copy.md', body)
    await f.owner.put('library/Revision.md', body.replace('version: A', 'version: B').replace('Early', 'Later'))
    const all = await createCatalog(f.owner.store, f.owner.base, f.owner.roots, f.owner.data)()
    const result = await matches(
      all,
      {
        ...blank,
        join: 'any',
        rules: [
          ['text', 'notice'],
          ['text', 'addendum'],
        ],
      },
      '',
      10,
    )
    const groups = new Set(result.rows.map((d) => d.copyGroup))
    assert({
      given: 'two overlapping searches, a duplicate and a revision',
      should: 'match each source once and give only identical copies a common display group',
      actual: [result.count, groups.size, result.rows.map((d) => d.edition).sort()],
      expected: [3, 2, ['A', 'A', 'B']],
    })
  } finally {
    await f.close()
  }
})
