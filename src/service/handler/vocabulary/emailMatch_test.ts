import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import { emailKindFor, inferPersonFromEmail } from './emailMatch.ts'
import { scoresFrom, suggestWithDraft, vocabularyOf } from './mod.ts'

async function buildTempNotebook(files: Record<string, string>) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'sky-email-match-'))
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(base, relative)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, content)
  }
  const store = await MarkdownStore.build({
    peopleDirs: [path.join(base, 'people')],
    orgDirs: [path.join(base, 'orgs')],
    timeDirs: [],
  })
  return { base, store, cleanup: () => rm(base, { recursive: true, force: true }) }
}

const NOTEBOOK_FILES = {
  'orgs/Atlas.md': '---\nname: Atlas\nsites:\n  - https://atlas.com\n  - https://atlas.io\n---\n',
  'orgs/Harbor.md': '---\nname: Harbor\nsite: https://www.harbor.com\n---\n',
  'people/AM-Dupont.md':
    '---\nname:\n  - AM Dupont\n  - Anne-Marie Dupont\n  - Anne-Marie D.\norg: Harbor\nemail:\n  business: am.dupont@harbor.eu\n---\n',
  'people/Omer-Levy.md':
    '---\nname: Omer Levy\norg: Harbor\nemail:\n  business:\n    - omer.levy@harbor.eu\n    - omerlevy@gmail.com\n---\n',
  'people/Elena-Silva.md': '---\nname:\n  - Eléna Silva\n  - Elena Silva\norg: Atlas\n---\n',
  'people/Elena-Cruz.md':
    '---\nname: Elena Cruz\norgs:\n  past:\n    - Atlas\nemail:\n  personal: hi@elenacruz.example\n---\n',
  'people/Nadia-Sato.md':
    '---\nname: Nadia Sato\norgs:\n  current:\n    - Atlas\nemail:\n  personal:\n  business:\n---\n',
  'people/Daniel-Brooks.md': '---\nname: Daniel Brooks\norg: Atlas\nemail:\n  business:\n    - daniel@atlas.com\n---\n',
  'people/Daniel-Martin.md': '---\nname: Daniel Martin\norgs:\n  current:\n    - Atlas\n---\n',
  'people/Multi-Org.md':
    '---\nname: Dana Park\norgs:\n  current:\n    - Atlas\n    - Harbor\nemail:\n  business: dana@multi.example\n---\n',
}

test(
  { name: 'email match - suggests people by alias, partial surname, initial, first name + org, and exact email' },
  async () => {
    const { base, store, cleanup } = await buildTempNotebook(NOTEBOOK_FILES)
    try {
      const vocabulary = await vocabularyOf(store, base)
      const scores = scoresFrom(
        [
          { name: 'Eléna Silva', score: 20, interactionCount: 5, lastInteraction: '2026-08-01' },
          { name: 'Elena Cruz', score: 25, interactionCount: 6, lastInteraction: '2026-08-02' },
          { name: 'Daniel Brooks', score: 15, interactionCount: 4, lastInteraction: '2026-08-01' },
        ],
        [],
        [],
      )
      const ask = (email: string) => suggestWithDraft(vocabulary, email, scores)

      assert({
        given:
          'work emails covering alias full name on coworker-inferred domain, bare first name with current vs past org, partial surname prefix, surname initial, exact saved email, and wrong-org initial',
        should:
          'match each person with their org hint, prefer current org over past org, avoid cross-org false matches, and never infer personal/multi-org domains as org domains',
        actual: {
          aliasOnCoworkerDomain: ask('anne-marie.dupont@harbor.eu'),
          firstCurrentBeatsPast: ask('elena@atlas.io'),
          partialSurnamePrefix: ask('nadia.sa@atlas.io'),
          surnameInitial: ask('daniel.b@atlas.io'),
          exactSaved: ask('omer.levy@harbor.eu'),
          wrongOrgInitial: ask('daniel.b@harbor.eu'),
          unclaimedBareFirst: ask('sam@example.com'),
          automated: ask('noreply@harbor.eu'),
          multiOrgDomain: vocabulary.orgDomains.get('multi.example') ?? null,
          personalCustomDomain: vocabulary.orgDomains.get('elenacruz.example') ?? null,
        },
        expected: {
          aliasOnCoworkerDomain: {
            items: [{ value: 'AM Dupont', type: 'person', path: 'people/AM-Dupont.md', hint: 'Harbor' }],
          },
          firstCurrentBeatsPast: {
            items: [{ value: 'Eléna Silva', type: 'person', path: 'people/Elena-Silva.md', hint: 'Atlas' }],
          },
          partialSurnamePrefix: {
            items: [{ value: 'Nadia Sato', type: 'person', path: 'people/Nadia-Sato.md', hint: 'Atlas' }],
          },
          surnameInitial: {
            items: [{ value: 'Daniel Brooks', type: 'person', path: 'people/Daniel-Brooks.md', hint: 'Atlas' }],
          },
          exactSaved: {
            items: [{ value: 'Omer Levy', type: 'person', path: 'people/Omer-Levy.md', hint: 'Harbor' }],
          },
          wrongOrgInitial: { items: [] },
          unclaimedBareFirst: { items: [] },
          automated: { items: [] },
          multiOrgDomain: null,
          personalCustomDomain: null,
        },
      })
    } finally {
      await cleanup()
    }
  },
)

test(
  { name: 'email match - infers a new-person draft only for clear first.last addresses when no person matches' },
  async () => {
    const { base, store, cleanup } = await buildTempNotebook(NOTEBOOK_FILES)
    try {
      const vocabulary = await vocabularyOf(store, base)
      assert({
        given: 'unmatched work, hyphenated, personal, single-name, initial, numeric, and role email addresses',
        should: 'offer a parsed draft with org and emailKind only for clear full names',
        actual: {
          workKnownOrg: suggestWithDraft(vocabulary, 'claire.bernard@harbor.eu'),
          hyphenated: suggestWithDraft(vocabulary, 'mary-ann.morel@harbor.eu'),
          personal: suggestWithDraft(vocabulary, 'jane.doe@gmail.com'),
          singleWord: suggestWithDraft(vocabulary, 'alex@harbor.eu'),
          singleInitial: suggestWithDraft(vocabulary, 'alex.k@harbor.eu'),
          digits: suggestWithDraft(vocabulary, 'user1.test@harbor.eu'),
          roleWords: suggestWithDraft(vocabulary, 'info.desk@harbor.eu'),
          directInferPersonal: inferPersonFromEmail('Alex.Rivera+tag@iCloud.com', vocabulary.orgDomains),
          emailKinds: [emailKindFor('jane@gmail.com'), emailKindFor('jane@atlas.io')],
        },
        expected: {
          workKnownOrg: {
            items: [],
            create: {
              name: 'Claire Bernard',
              email: 'claire.bernard@harbor.eu',
              emailKind: 'business',
              org: 'Harbor',
            },
          },
          hyphenated: {
            items: [],
            create: {
              name: 'Mary-Ann Morel',
              email: 'mary-ann.morel@harbor.eu',
              emailKind: 'business',
              org: 'Harbor',
            },
          },
          personal: {
            items: [],
            create: {
              name: 'Jane Doe',
              email: 'jane.doe@gmail.com',
              emailKind: 'personal',
            },
          },
          singleWord: { items: [] },
          singleInitial: { items: [] },
          digits: { items: [] },
          roleWords: { items: [] },
          directInferPersonal: {
            name: 'Alex Rivera',
            email: 'alex.rivera+tag@icloud.com',
            emailKind: 'personal',
          },
          emailKinds: ['personal', 'business'],
        },
      })
    } finally {
      await cleanup()
    }
  },
)

test({ name: 'email match - suggest route returns matches and new-person drafts for email queries' }, async () => {
  const { base, store, cleanup } = await buildTempNotebook(NOTEBOOK_FILES)
  try {
    const app = createTestHttpApp([path.join(base, 'people'), path.join(base, 'orgs')], {
      markdownStore: store,
    })
    const matched = await app.request('http://localhost/docs/_api/suggest?name=nadia.sa%40atlas.io')
    const created = await app.request('http://localhost/docs/_api/suggest?name=claire.bernard%40harbor.eu')
    assert({
      given: 'an email matching an existing person and an unmatched first.last work email',
      should: 'return items for the match and create draft for the new person',
      actual: [await matched.json(), await created.json()],
      expected: [
        { items: [{ value: 'Nadia Sato', type: 'person', path: 'people/Nadia-Sato.md', hint: 'Atlas' }] },
        {
          items: [],
          create: {
            name: 'Claire Bernard',
            email: 'claire.bernard@harbor.eu',
            emailKind: 'business',
            org: 'Harbor',
          },
        },
      ],
    })
  } finally {
    await cleanup()
  }
})
