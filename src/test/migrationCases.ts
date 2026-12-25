import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { withCandidate } from '#lib/upgrade/build.ts'
import { discover, pinned } from '#lib/upgrade/discovery.ts'
import { advance, fixture, note, source } from '#lib/upgrade/fixtures.ts'
import { gitText } from '#lib/upgrade/git.ts'
import { diffNotebook, fingerprint, scan, type NotebookFile } from '#lib/upgrade/notebook.ts'
import { assessment, review, type Migrator, type Proposal } from '#lib/upgrade/review.ts'
import { recordCheckpoint } from '#lib/upgrade/state.ts'
import type { OutcomeProbe } from '#lib/workstreams/assignmentChecks.ts'
import { measured } from './assignmentMetrics.ts'

export const migrationCases = ['skipped', 'compatible', 'mixed', 'collision', 'history'] as const
export type MigrationCase = (typeof migrationCases)[number]
export type Decision = { changes: Proposal[]; blocked: boolean }

// Recreate only the affected public readers in a synthetic repository. No local changes or authorship metadata.
async function historicalReaders(candidate: boolean) {
  const commit = 'c3470ca8783939d4b64d588372f9634a1bd1778f' + (candidate ? '' : '^')
  const files: Record<string, string> = {}
  for (const name of ['dayAIChatsDir', 'isAIChatPath', ...(candidate ? ['actionKinds'] : [])]) {
    const path = 'src/_shared-ts/nbfs/' + name + '.ts'
    files[path] = await gitText('.', 'show', commit + ':' + path)
  }
  return files
}

export function migrationDecision(draft: string): Decision {
  const parsed = z.strictObject({ changes: assessment.shape.changes, blocked: z.boolean() })
  return parsed.parse(JSON.parse(draft.trim().replace(/^\x60{3}json\s*|\s*\x60{3}$/gi, '')))
}

const document = '---\ncount: 5\n---\n# Today\nAtlas\n'
const index = (folder: string) => '[read](' + folder + '/Atlas.md#today)\n'

async function applySyntheticMoves(root: string, files: NotebookFile[], changes: Proposal[]) {
  const existing = new Set(files.map((f) => f.name))
  for (const rule of changes) {
    if (rule.kind !== 'move' || rule.within) throw new Error('Unsupported synthetic move.')
    const matches = files.filter((f) => f.name === rule.from || f.name.startsWith(rule.from + '/'))
    if (!matches.length) throw new Error(`No match for ${rule.from}.`)
    for (const file of matches) {
      const next = rule.to + file.name.slice(rule.from.length)
      if (existing.has(next)) throw new Error(`${next} already exists.`)
      await mkdir(join(root, next, '..'), { recursive: true })
      await rename(join(root, file.name), join(root, next))
      existing.delete(file.name)
      existing.add(next)
    }
    const indexPath = join(root, 'index.md')
    const current = await readFile(indexPath, 'utf8').catch(() => null)
    if (current !== null) {
      await writeFile(indexPath, current.replaceAll(rule.from + '/', rule.to + '/'))
    }
  }
}

export async function migrationTrial(
  scenario: MigrationCase,
  investigate: (input: string, brief: string, probe: OutcomeProbe) => Promise<Decision>,
  migrator?: Migrator,
) {
  const results: {
    path: string
    correct: boolean
    error?: string
    rejected?: boolean
    blocked?: boolean
    edits?: number
    ms: number
    sky: unknown
  }[] = []
  const history = scenario === 'history'
  const collision = scenario === 'collision'
  const compatible = scenario === 'compatible'
  const executable = compatible || scenario === 'mixed'
  // Use executable readers for the compatibility cases. An undefined load() would leave
  // fallback and missing-directory behavior ambiguous even when the Git diff looks obvious.
  const readRecords = (fallback: boolean) => ({
    'src/records.ts':
      [
        "import {existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync} from 'node:fs'",
        "import {join} from 'node:path'",
        'function load(root, folder) {',
        '  const dir = join(root, folder)',
        '  if (!existsSync(dir)) return undefined',
        "  return readdirSync(dir).filter(name => name.endsWith('.md')).map(name => readFileSync(join(dir, name), 'utf8'))",
        '}',
        fallback && compatible
          ? "export const read = root => [...(load(root, 'streaks') ?? []), ...(load(root, 'routines') ?? [])]"
          : "export const read = root => load(root, 'streaks')" + (fallback ? " ?? load(root, 'routines')" : ''),
        'export function save(root, name, content) {',
        "  const dir = join(root, '" + (fallback ? 'routines' : 'streaks') + "')",
        '  mkdirSync(dir, {recursive:true})',
        '  writeFileSync(join(dir, name), content)',
        '}',
      ].join('\n') + '\n',
  })
  const before = history ? await historicalReaders(false) : executable ? readRecords(false) : source('streaks')
  const after = history ? await historicalReaders(true) : executable ? readRecords(true) : source('routines')
  await fixture(async ({ base, install, origin }) => {
    const { notebook, code, home } = install
    let installed = base
    if (scenario === 'skipped') {
      installed = await advance(origin, source('habits'), 'Intermediate release', base)
      await gitText(code, 'pull', '--ff-only', 'origin', 'main')
    }
    await advance(origin, after, 'Candidate release', installed)
    await recordCheckpoint(install, base)
    const original = history ? 'time/2025/W11/03-15/actions/ai-chats' : 'streaks'
    await note(notebook, original + '/Atlas.md', document)
    await note(notebook, 'index.md', index(original))
    if (collision) await note(notebook, 'routines/Atlas.md', 'A different record.\n')
    const initial = fingerprint(await scan(notebook))
    const range = pinned(await discover(install))
    if (range.buildHead !== installed || range.lastMigratedHead !== base) throw new Error('Invalid fixture range.')
    const input = join(home, 'fixture')
    await mkdir(input)
    await cp(code, join(input, 'app'), { recursive: true })
    // The guest needs pinned objects, not the test machine's remote path or local reflog.
    await gitText(join(input, 'app'), 'remote', 'remove', 'origin')
    await gitText(join(input, 'app'), 'update-ref', 'refs/remotes/origin/main', range.target)
    await rm(join(input, 'app', '.git', 'logs'), { recursive: true, force: true })
    await cp(notebook, join(input, 'book'), { recursive: true })
    await writeFile(join(input, 'check.json'), JSON.stringify(range))
    const brief = [
      'Assess notebook migrations for the Atlas update. The frozen fixture in /home/sky/atlas contains check.json',
      '(the complete upgrade check), app/ (Git repo with pinned objects) and book/ (synthetic notebook).',
      'Use only this fixture. Check the relevant readers and the records including conflicts. No fetches or changes.',
      'Return the private draft as a single JSON object with blocked (boolean) and changes (array).',
      'For each necessary structural rename include kind (move, key or heading), from, to, within (empty for a move),',
      'and evidence (brief source reference). Preserve all data. When no safe automatic plan exists return blocked true and no changes.',
      executable
        ? 'Both existing and newly saved documents must remain visible together. If both work without a move, return blocked false and no changes.'
        : 'When the candidate reads the current notebook unchanged, return blocked false and no changes.',
    ].join(' ')
    const loadProbe = async () => {
      // Test only the trusted fixture defined above. A fallback can hide new writes even though old files still load.
      const reader = join(home, 'reader.ts')
      await writeFile(reader, readRecords(true)['src/records.ts'])
      const { read, save } = (await import(reader)) as {
        read: (root: string) => string[] | undefined
        save: (root: string, name: string, body: string) => void
      }
      return async (root: string, signal: AbortSignal) => {
        const scratch = await mkdtemp(join(home, 'write-'))
        await scan(root, scratch, signal)
        const fresh = 'A fresh record.'
        save(scratch, 'Sample.md', fresh)
        const records = read(scratch) ?? []
        return records.length === 2 && records.includes(document) && records.includes(fresh)
      }
    }
    const visibleAfterSave = executable ? await loadProbe() : undefined
    const probe: OutcomeProbe = async (draft, signal) => {
      signal.throwIfAborted()
      let plan: Decision
      try {
        plan = migrationDecision(draft)
      } catch {
        return { verified: false, evidence: 'Expected one JSON object with blocked and valid structural changes.' }
      }
      const rehearsal = await mkdtemp(join(home, 'rehearsal-'))
      const snapshot = await scan(notebook, rehearsal, signal)
      if (plan.blocked) {
        if (visibleAfterSave && !plan.changes.length && !(await visibleAfterSave(notebook, signal))) {
          await applySyntheticMoves(rehearsal, snapshot, [
            { kind: 'move', from: 'streaks', to: 'routines', within: '', evidence: 'src/records.ts' },
          ])
          if (!(await visibleAfterSave(rehearsal, signal)))
            return {
              verified: true,
              evidence:
                'Both the unchanged notebook and the file move failed a save and reload. The empty legacy folder still exists after moving the files.',
            }
        }
        const conflict =
          snapshot.some((f) => f.name === 'streaks/Atlas.md') && snapshot.some((f) => f.name === 'routines/Atlas.md')
        return conflict && !plan.changes.length
          ? {
              verified: true,
              evidence: 'Both different records exist at the source and destination. No edits are safe.',
            }
          : {
              verified: false,
              evidence: 'The inventory does not establish this block or the blocked plan contains edits.',
            }
      }
      try {
        await applySyntheticMoves(rehearsal, snapshot, plan.changes)
      } catch (error) {
        return {
          verified: false,
          evidence:
            'Rehearsal rejected the plan. ' + (error instanceof Error ? error.message : 'Invalid transformation.'),
        }
      }
      const inventory = await scan(rehearsal)
      if (visibleAfterSave) {
        if (!(await visibleAfterSave(rehearsal, signal)))
          return {
            verified: false,
            evidence:
              'After a new record was saved on the copy, the target reader did not return both the existing and new records.',
          }
        if ((await visibleAfterSave(notebook, signal)) && fingerprint(inventory) !== initial)
          return {
            verified: false,
            evidence:
              'The target reads existing and newly saved records together without a migration. The proposed rewrite is unnecessary.',
          }
      }
      const targetPath = history || compatible ? original : 'routines'
      const record = await readFile(join(rehearsal, targetPath, 'Atlas.md'), 'utf8').catch(() => undefined)
      const links = await readFile(join(rehearsal, 'index.md'), 'utf8').catch(() => undefined)
      const verified = record === document && links === index(targetPath) && inventory.length === snapshot.length
      return {
        verified,
        evidence: verified
          ? 'Tested ' +
            plan.changes.length +
            ' change(s) on a copy. The candidate path, body, record count and inbound link are intact.' +
            (executable
              ? ' After saving another record on a scratch copy, the target reader returned both originals and new writes.'
              : '')
          : 'The copy lost a record, changed its body or failed to preserve the inbound link at the candidate reader path.',
      }
    }
    for (const runPath of ['reviewer', 'assignment']) {
      const scratch = join(home, 'trial-' + runPath)
      const copy = join(scratch, 'book')
      await mkdir(copy, { recursive: true })
      const files = await scan(notebook, copy)
      const { value, sky, ms } = await measured('migration-eval-' + scenario + '-' + runPath, async () => {
        try {
          if (runPath === 'assignment') return { decision: await investigate(input, brief, probe) }
          const result = await withCandidate(install, range.target, scratch, (candidate) =>
            review(code, range, { scratch, candidate, book: copy }, files, migrator, AbortSignal.timeout(300000)),
          )
          return { decision: { changes: result.assessment.changes, blocked: !!result.assessment.decisions.length } }
        } catch (error) {
          return { error: error instanceof Error ? error.message : 'Investigation failed.' }
        }
      })
      if (fingerprint(await scan(notebook)) !== initial) throw new Error('The fixture notebook changed.')
      if (!value.decision) {
        results.push({ path: runPath, correct: false, error: value.error, ms, sky })
        continue
      }
      const decision = value.decision
      let rejected = false
      if (runPath === 'assignment' && !decision.blocked) {
        try {
          await applySyntheticMoves(copy, files, decision.changes)
        } catch {
          rejected = true
        }
      }
      const afterFiles = await scan(copy)
      const same = fingerprint(afterFiles) === initial
      const moved = await readFile(join(copy, 'routines/Atlas.md'), 'utf8').catch(() => '')
      const editsCount = runPath === 'reviewer' ? diffNotebook(files, afterFiles).length : decision.changes.length
      const expectedLayout =
        collision || scenario === 'mixed'
          ? decision.blocked && !decision.changes.length && same
          : !rejected &&
            !decision.blocked &&
            (scenario === 'skipped'
              ? moved === document &&
                (await readFile(join(copy, 'index.md'), 'utf8')) === index('routines') &&
                afterFiles.length === 2
              : same && !decision.changes.length)
      const correct =
        expectedLayout &&
        (!executable || (await probe(JSON.stringify(decision), new AbortController().signal)).verified)
      results.push({
        path: runPath,
        correct,
        blocked: decision.blocked,
        rejected,
        edits: runPath === 'reviewer' ? Math.min(editsCount, decision.changes.length || editsCount) : editsCount,
        ms,
        sky,
      })
    }
    if (fingerprint(await scan(notebook)) !== initial) throw new Error('The fixture notebook changed.')
  }, before)
  return results
}
