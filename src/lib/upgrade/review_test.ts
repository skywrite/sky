import { mkdir, readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { DEFAULT_CI_GATE } from './ci.ts'
import { discover, pinned } from './discovery.ts'
import { manual, manualRollback, production, type EngineTools } from './engine.ts'
import { advance, fixture, note, problem, source } from './fixtures.ts'
import { gitText } from './git.ts'
import { diffNotebook, fingerprint, scan } from './notebook.ts'
import { createPlan, readPlan } from './plan.ts'
import { parsedRecord } from './probe.ts'
import { migrationPrompt, review, type Assessment, type Migrator } from './review.ts'
import { checkpoint, recordCheckpoint } from './state.ts'

const okAssessment: Assessment = {
  complete: true,
  summary: 'Migrated notebook files.',
  dependencies: [],
  compatibility: [],
  verification: ['Checked candidate files.'],
  decisions: [],
  changes: [{ kind: 'move', within: '', from: 'streaks', to: 'routines', evidence: 'src/records.ts' }],
}

function makeBuilds(): EngineTools['builds'] {
  return {
    prepare: async ({ code }) => {
      await mkdir(path.join(code, 'node_modules'))
      await mkdir(path.join(code, 'src/node_modules'))
    },
    smoke: async () => {},
    probe: async ({ notebook }) =>
      Promise.all(
        (await scan(notebook)).map(async ({ name }) => ({
          name,
          indexed: true,
          typed: true,
          problems: 0,
          relationships: [],
          parsed: parsedRecord(Document.fromMarkdown(await readFile(path.join(notebook, name), 'utf8'))),
        })),
      ),
  }
}

test('diffNotebook detects edits, moves, moved+edited files, creates, deletes, and case collisions', () => {
  const before = [
    { name: 'unchanged.md', hash: 'h0', mode: 0o644 },
    { name: 'edited.md', hash: 'h1', mode: 0o644 },
    { name: 'streaks/Atlas.md', hash: 'h2', mode: 0o644 },
    { name: 'old/MovedAndEdited.md', hash: 'h3', mode: 0o644 },
    { name: 'obsolete.md', hash: 'h4', mode: 0o644 },
  ]
  const after = [
    { name: 'unchanged.md', hash: 'h0', mode: 0o644 },
    { name: 'edited.md', hash: 'h1b', mode: 0o644 },
    { name: 'routines/Atlas.md', hash: 'h2', mode: 0o644 },
    { name: 'next/MovedAndEdited.md', hash: 'h3b', mode: 0o644 },
    { name: 'added.md', hash: 'h5', mode: 0o644 },
  ]
  const edits = diffNotebook(before, after)
  let caseError = ''
  try {
    diffNotebook([{ name: 'Note.md', hash: 'a', mode: 0o644 }], [{ name: 'note.md', hash: 'a', mode: 0o644 }])
  } catch (error) {
    caseError = error instanceof Error ? error.message : String(error)
  }
  assert({
    given: 'a mix of unchanged, edited, moved, moved+edited, created, deleted, and case-only paths',
    should: 'classify each transition accurately and reject case-only renames',
    actual: [edits, caseError.includes('Case-only')],
    expected: [
      [
        { from: 'obsolete.md', to: null, before: 'h4', after: null, mode: 0o644 },
        { from: 'old/MovedAndEdited.md', to: 'next/MovedAndEdited.md', before: 'h3', after: 'h3b', mode: 0o644 },
        { from: 'streaks/Atlas.md', to: 'routines/Atlas.md', before: 'h2', after: 'h2', mode: 0o644 },
        { from: 'edited.md', to: 'edited.md', before: 'h1', after: 'h1b', mode: 0o644 },
        { from: null, to: 'added.md', before: null, after: 'h5', mode: 0o644 },
      ],
      true,
    ],
  })
})

test('End-to-end harness migration edits a staging copy, stages files, applies atomically, and rolls back cleanly', async () => {
  await fixture(async ({ base, install, origin }) => {
    const { notebook, code } = install
    const second = await advance(origin, source('habits'), 'Middle revision', base)
    const target = await advance(origin, source('routines'), 'Latest revision', second)
    await recordCheckpoint(install, base)
    await writeFile(path.join(code, '.git/info/exclude'), 'node_modules/\n')
    await note(code, 'src/node_modules/previous', 'old')
    const legacyDoc = '---\nattachments: photo.jpg\n---\nKeep these words.\n'
    const migratedDoc = '---\nattachments:\n  - file: photo.jpg\n---\nKeep these words.\n'
    await note(notebook, 'streaks/Atlas.md', legacyDoc)
    await note(notebook, 'index.md', '[read](streaks/Atlas.md)\n')
    await note(notebook, 'legacy.md', 'Obsolete record\n')
    const originalFingerprint = fingerprint(await scan(notebook))
    const seen: { commits?: number; hasCandidate?: boolean; base?: string; target?: string } = {}
    const migrator: Migrator = async (ws) => {
      seen.commits = ws.commits
      seen.base = ws.base
      seen.target = ws.range.target
      seen.hasCandidate = (await gitText(ws.candidate, 'rev-parse', 'HEAD')) === target
      // Perform complex migration directly on staging book: move+restructure YAML, rewrite link, delete legacy, add new.
      await mkdir(path.join(ws.book, 'routines'), { recursive: true })
      await unlink(path.join(ws.book, 'streaks/Atlas.md'))
      await writeFile(path.join(ws.book, 'routines/Atlas.md'), migratedDoc)
      await writeFile(path.join(ws.book, 'index.md'), '[read](routines/Atlas.md)\n')
      await unlink(path.join(ws.book, 'legacy.md'))
      await mkdir(path.join(ws.book, 'automations'), { recursive: true })
      await writeFile(path.join(ws.book, 'automations/waiting.md'), '---\nkind: system\n---\n')
      await writeFile(
        ws.resultPath,
        JSON.stringify({
          ...okAssessment,
          changes: [
            { kind: 'move', within: '', from: 'streaks', to: 'routines', evidence: 'src/records.ts' },
            {
              kind: 'edit',
              within: 'routines/Atlas.md',
              from: 'attachments: photo.jpg',
              to: 'attachments list',
              evidence: 'src/records.ts',
            },
          ],
        }),
      )
    }
    const tools: EngineTools = {
      ci: async (_c, sha, options) => ({
        status: 'passed',
        gate: options?.gate ?? DEFAULT_CI_GATE,
        target: sha,
        reason: 'Passed',
      }),
      builds: makeBuilds(),
      migrator,
    }
    const plan = await manual(install, { action: 'plan' }, tools)
    if (!plan) throw new Error('Expected migration plan')
    assert({
      given: 'a multi-commit upgrade with complex YAML edits, move, create, and delete in the staging copy',
      should: 'leave the live notebook untouched during planning and persist exact staged edits',
      actual: [
        seen,
        plan.commits,
        plan.edits.map((e) => [e.from, e.to]),
        fingerprint(await scan(notebook)),
        await checkpoint(install),
        (await readPlan(install, plan.id)).id,
      ],
      expected: [
        { commits: 2, hasCandidate: true, base, target },
        2,
        [
          ['legacy.md', null],
          ['streaks/Atlas.md', 'routines/Atlas.md'],
          ['index.md', 'index.md'],
          [null, 'automations/waiting.md'],
        ],
        originalFingerprint,
        base,
        plan.id,
      ],
    })
    await manual(install, { action: 'apply', id: plan.id }, tools)
    assert({
      given: 'executing the planned harness migration',
      should: 'publish all moves, complex YAML edits, creates, and deletes live and advance checkpoint',
      actual: [
        await checkpoint(install),
        await readFile(path.join(notebook, 'routines/Atlas.md'), 'utf8'),
        await readFile(path.join(notebook, 'index.md'), 'utf8'),
        await readFile(path.join(notebook, 'automations/waiting.md'), 'utf8'),
        await readFile(path.join(notebook, 'legacy.md'), 'utf8').catch(() => null),
        await readFile(path.join(notebook, 'streaks/Atlas.md'), 'utf8').catch(() => null),
      ],
      expected: [target, migratedDoc, '[read](routines/Atlas.md)\n', '---\nkind: system\n---\n', null, null],
    })
    await manualRollback(install, true)
    assert({
      given: 'rolling back a harness migration with moves, edits, creates, and deletes',
      should: 'restore every original file byte-for-byte and retire created files',
      actual: [
        await checkpoint(install),
        await gitText(code, 'rev-parse', 'HEAD'),
        fingerprint(await scan(notebook)),
        await readFile(path.join(notebook, 'streaks/Atlas.md'), 'utf8'),
        await readFile(path.join(notebook, 'legacy.md'), 'utf8'),
        await readFile(path.join(notebook, 'automations/waiting.md'), 'utf8').catch(() => null),
      ],
      expected: [base, base, originalFingerprint, legacyDoc, 'Obsolete record\n', null],
    })
  })
})

test('An empty current notebook skips the harness, while an existing unverified notebook requires a valid complete report', async () => {
  await fixture(async ({ install }) => {
    const { notebook, code, home } = install
    const empty = await review(
      code,
      pinned(await discover(install)),
      { scratch: home, candidate: code, book: notebook },
      [],
      async () => {
        throw new Error('No harness call is needed for an empty current notebook.')
      },
    )
    await note(notebook, 'streaks/Atlas.md', 'Sample')
    const range = pinned(await discover(install))
    const missingReport = await problem(
      createPlan(install, range, async () => {
        // Harness exited without writing result.json
      }),
    )
    const invalidJson = await problem(
      createPlan(install, range, async (ws) => {
        await writeFile(ws.resultPath, '{not json')
      }),
    )
    const incomplete = await problem(
      createPlan(install, range, async (ws) => {
        await writeFile(ws.resultPath, JSON.stringify({ ...okAssessment, complete: false, summary: 'Stopped early.' }))
      }),
    )
    const blocked = await createPlan(install, range, async (ws) => {
      // Even if a harness edited book/ alongside an unresolved decision, blocked plans must stage no edits.
      await writeFile(path.join(ws.book, 'streaks/Atlas.md'), 'Modified')
      await writeFile(
        ws.resultPath,
        JSON.stringify({ ...okAssessment, changes: [], decisions: ['Resolve conflict first.'] }),
      )
    })
    assert({
      given: 'an empty baseline, missing/invalid/incomplete reports, and a blocked plan with decisions',
      should: 'fast-path empty notebooks, reject invalid reports, and stage zero edits when decisions exist',
      actual: [
        empty.assessment.changes,
        missingReport.includes('valid report'),
        invalidJson.includes('valid report'),
        incomplete.includes('incomplete') && incomplete.includes('Stopped early.'),
        blocked.assessment.decisions,
        blocked.edits,
        await checkpoint(install),
      ],
      expected: [[], true, true, true, ['Resolve conflict first.'], [], null],
    })
  })
})

test('First adoption can include a known prior build without claiming it was verified', async () => {
  await fixture(async ({ install, base, origin }) => {
    await note(install.notebook, 'streaks/Atlas.md', 'One record')
    await advance(origin, source('routines'), 'New build', base)
    const target = (await discover(install)).target!
    await gitText(install.code, 'merge', '--ff-only', target)
    const plan = await manual(
      install,
      { action: 'plan', from: base },
      {
        ...production,
        migrator: async (ws) => {
          await mkdir(path.join(ws.book, 'routines'), { recursive: true })
          await rename(path.join(ws.book, 'streaks/Atlas.md'), path.join(ws.book, 'routines/Atlas.md'))
          await writeFile(ws.resultPath, JSON.stringify(okAssessment))
        },
      },
    )
    const first = await checkpoint(install)
    await recordCheckpoint(install, target)
    const error = await problem(manual(install, { action: 'plan', from: base }))
    assert({
      given: 'a Git upgrade predating the first checkpoint',
      should:
        'pass the earlier range to the harness, leave the baseline unverified, and refuse to override a later checkpoint',
      actual: [plan?.commits, plan?.edits[0]?.to, first, error.includes('--from')],
      expected: [1, 'routines/Atlas.md', null, true],
    })
  })
})

test('Notebook scanning still rejects symlinks outside the notebook tree', async () => {
  await fixture(async ({ install }) => {
    await symlink(install.home, path.join(install.notebook, 'outside'))
    const err = await problem(scan(install.notebook))
    assert({
      given: 'a symlink inside the notebook',
      should: 'refuse to scan it during upgrade staging',
      actual: Boolean(err),
      expected: true,
    })
  })
})

test('Agent upgrades stage only generated defaults, with exact before images for rollback', async () => {
  await fixture(
    async ({ base, install, origin }) => {
      const { notebook, home, code } = install
      await advance(origin, source('routines'), 'Update agent defaults', base)
      await recordCheckpoint(install, base)
      await writeFile(path.join(code, '.git/info/exclude'), 'node_modules/\n')
      await note(home, '.sky/config.jsonc', JSON.stringify({ agent: { name: 'Atlas', role: 'Catalog research' } }))
      const custom = '## Responsibilities\n\nReview the catalog.\n\n### How to work\n\nAsk before ordering.'
      const generated =
        '\n\n### Initiative\n\nSuggest new work within this role. Wait for my go-ahead.\n\n### Approvals\n\nBring me the result for final review.'
      const tail = '\n\n## Success\n\nAccount for each item.\n'
      const header = '---\nkind: system\nrun: agent:heartbeat\nevery: 15m\nstatus: paused\n---\n\n'
      const original = [
        'Look for timely work within my role.\n',
        'Review my commitments, open to-dos, reminders, projects, responsibilities in About Me and material shared with me.',
        'Notice upcoming commitments, changed facts and opportunities that need attention.',
        'Suggest a next step when the owner wants to decide first. Otherwise make useful progress within my authority.',
        'Leave existing assignments to Projects. Stay quiet when there is nothing useful to do.\n',
      ].join('\n')
      await note(notebook, 'me/about.md', custom + generated + tail)
      await note(notebook, 'automations/heartbeat.md', header + original)
      await note(notebook, 'automations/agent-heartbeat.md', header + original + 'Review on Fridays.\n')
      const before = fingerprint(await scan(notebook))
      const tools: EngineTools = {
        ci: async (_c, sha, options) => ({
          status: 'passed',
          gate: options?.gate ?? DEFAULT_CI_GATE,
          target: sha,
          reason: 'Passed',
        }),
        builds: makeBuilds(),
        migrator: async (ws) => {
          assert({
            given: 'a paused guest heartbeat, a customized charter and a generated start hold',
            should: 'present the two known edits for review and preserve the custom text',
            actual: [
              migrationPrompt(ws).includes('me/about.md, automations/heartbeat.md'),
              await readFile(path.join(ws.book, 'me/about.md'), 'utf8'),
              (await readFile(path.join(ws.book, 'automations/heartbeat.md'), 'utf8')).startsWith(
                header + 'Start from my brief',
              ),
              await readFile(path.join(ws.book, 'automations/agent-heartbeat.md'), 'utf8'),
            ],
            expected: [true, custom + tail, true, header + original + 'Review on Fridays.\n'],
          })
          await writeFile(
            ws.resultPath,
            JSON.stringify({
              ...okAssessment,
              changes: ws.prepared?.map((within) => ({
                kind: 'edit',
                within,
                from: 'Legacy generated text',
                to: 'Current defaults',
                evidence: 'Agent policy migration',
              })),
            }),
          )
        },
      }
      const plan = await manual(install, { action: 'plan' }, tools)
      if (!plan) throw new Error('Expected agent upgrade plan')
      const unchanged = fingerprint(await scan(notebook)) === before
      await manual(install, { action: 'apply', id: plan.id }, tools)
      const applied = await readFile(path.join(notebook, 'me/about.md'), 'utf8')
      await manualRollback(install, true)
      assert({
        given: 'the verified upgrade plan',
        should: 'apply only the staged edits and restore the exact source on rollback',
        actual: [plan.edits.length, unchanged, applied, fingerprint(await scan(notebook))],
        expected: [2, true, custom + tail, before],
      })
    },
    undefined,
    { headless: true },
  )
})
