import { constants } from 'node:fs'
import { chmod, copyFile, mkdir, rename, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { build, prepare, probe, smoke, withCandidate, type Build } from './build.ts'
import { recheck, type Range } from './discovery.ts'
import { gitText } from './git.ts'
import {
  diffNotebook,
  fingerprint,
  hashFile,
  location,
  NotebookChanged,
  scan,
  type Edit,
  type NotebookFile,
} from './notebook.ts'
import { verifyRecords, type ReadRecord } from './probe.ts'
import { guestReviewHarness, review, type Migrator, type Review, type ReviewHarness } from './review.ts'
import { digest, type Installation } from './state.ts'
import { temporary } from './workspace.ts'

export interface UpgradePlan extends Review {
  id: string
  range: Range
  before: string
  after: string
  edits: Edit[]
}

export function planFilesDir(install: Installation, id: string) {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Use the full plan ID from sky upgrade:plan.')
  return path.join(install.state, 'plans', id)
}

export function expectedFiles(files: NotebookFile[], edits: Edit[]): NotebookFile[] {
  const byFrom = new Map<string, Edit>()
  const created: NotebookFile[] = []
  for (const edit of edits) {
    if (edit.from !== null) byFrom.set(edit.from, edit)
    else if (edit.to !== null && edit.after !== null) {
      created.push({ name: edit.to, hash: edit.after, mode: edit.mode })
    }
  }
  const result: NotebookFile[] = []
  for (const file of files) {
    const edit = byFrom.get(file.name)
    if (!edit) result.push(file)
    else if (edit.to !== null && edit.after !== null) {
      result.push({ name: edit.to, hash: edit.after, mode: edit.mode })
    }
  }
  result.push(...created)
  return result.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

async function verifyStagedFiles(dir: string, edits: Edit[]) {
  for (const [i, edit] of edits.entries()) {
    if (edit.to === null || edit.after === null) continue
    if ((await hashFile(path.join(dir, `after-${i}`))) !== edit.after)
      throw new Error(`The staged migration copy for ${edit.to} is missing or damaged. Run sky upgrade:plan again.`)
  }
}

async function applyPlanEdits(install: Installation, plan: UpgradePlan, book: string, signal?: AbortSignal) {
  if (!plan.edits.length) return
  const dir = planFilesDir(install, plan.id)
  await verifyStagedFiles(dir, plan.edits)
  for (const [i, edit] of plan.edits.entries()) {
    signal?.throwIfAborted()
    if (edit.from !== null) {
      const source = await location(book, edit.from)
      if ((await hashFile(source)) !== edit.before) throw new NotebookChanged()
      await unlink(source)
    }
    if (edit.to !== null && edit.after !== null) {
      const dest = await location(book, edit.to)
      await mkdir(path.dirname(dest), { recursive: true })
      await copyFile(path.join(dir, `after-${i}`), dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
      await chmod(dest, edit.mode)
      if ((await hashFile(dest)) !== edit.after)
        throw new Error(`The rehearsed copy for ${edit.to} does not match the authorized plan.`)
    }
  }
}

export async function createPlan(
  install: Installation,
  range: Range,
  migrator?: Migrator,
  signal?: AbortSignal,
): Promise<UpgradePlan> {
  const stage = (harness: ReviewHarness) => stagePlan(install, range, harness, migrator, signal)
  if (migrator || (await guestReviewHarness(install)) !== 'codex') return stage('pi')
  const { recoverWithPi } = await import('#lib/agents/terminal/fallback.ts')
  // Restart the entire review. A failed turn can leave both a plausible report and partial edits in scratch.
  return recoverWithPi(
    signal ?? new AbortController().signal,
    () => stage('codex'),
    () => stage('pi'),
    (plan) => (plan.assessment.decisions.length ? 'blocked' : 'completed'),
  )
}

async function stagePlan(
  install: Installation,
  range: Range,
  harness: ReviewHarness,
  migrator?: Migrator,
  signal?: AbortSignal,
): Promise<UpgradePlan> {
  signal?.throwIfAborted()
  await recheck(install, range)
  return temporary(install, async (dir) => {
    const book = path.join(dir, 'book')
    const files = await scan(install.notebook, book, signal)
    const before = fingerprint(files)
    const report = await withCandidate(
      install,
      range.target,
      dir,
      async (candidate) => {
        const workspace = { scratch: dir, candidate, book }
        if (!install.headless) return review(install.code, range, workspace, files, migrator, signal)
        const { stageAgentBriefs } = await import('#lib/agents/upgradeBrief.ts')
        const prepared = await stageAgentBriefs(install.home, book, files)
        const { managedGuest } = await import('#lib/agents/managedGuest.ts')
        let agentContext
        if (managedGuest()) {
          const { stageAgentContext } = await import('#lib/agents/upgradeContext.ts')
          agentContext = await stageAgentContext(install, dir, await import('#config'))
        }
        return review(install.code, range, { ...workspace, prepared, agentContext }, files, migrator, signal, harness)
      },
      signal,
    )
    let edits: Edit[] = []
    let after = before
    if (!report.assessment.decisions.length) {
      try {
        const afterFiles = await scan(book, undefined, signal)
        edits = diffNotebook(files, afterFiles)
        after = fingerprint(afterFiles)
        if (after !== fingerprint(expectedFiles(files, edits)))
          throw new Error('Could not reconcile the migrated notebook files.')
      } catch (error) {
        signal?.throwIfAborted()
        report.assessment.decisions.push(error instanceof Error ? error.message : 'Review the migrated files manually.')
        edits = []
        after = before
      }
    }
    const data = { range, ...report, before, after, edits }
    const id = digest(JSON.stringify(data))
    if (edits.some((edit) => edit.to !== null)) {
      const staged = path.join(dir, 'staged')
      await mkdir(staged, { recursive: true, mode: 0o700 })
      for (const [i, edit] of edits.entries()) {
        if (edit.to === null || edit.after === null) continue
        const src = await location(book, edit.to)
        const dst = path.join(staged, `after-${i}`)
        await copyFile(src, dst, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        if ((await hashFile(dst)) !== edit.after)
          throw new Error(`The staged copy for ${edit.to} does not match its hash.`)
      }
      const filesDir = planFilesDir(install, id)
      await mkdir(path.dirname(filesDir), { recursive: true, mode: 0o700 })
      await rename(staged, filesDir).catch(async (error: unknown) => {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error
        await verifyStagedFiles(filesDir, edits)
      })
    }
    const plan = { id, ...data }
    await writeJson(path.join(install.state, 'plans', id + '.json'), plan)
    return plan
  })
}

export async function readPlan(install: Installation, id: string) {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Use the full plan ID from sky upgrade:plan.')
  const saved = await readJson<UpgradePlan>(path.join(install.state, 'plans', id + '.json'))
  if (!saved) throw new Error('No plan with this ID exists for this notebook. Run sky upgrade:plan.')
  const { id: recorded, ...data } = saved
  if (recorded !== id || digest(JSON.stringify(data)) !== id)
    throw new Error('This plan changed. Run sky upgrade:plan again.')
  return saved
}

/** An app-only update carries a pinned Git range and no notebook plan or approval ID. */
export type Update = UpgradePlan | { range: Range }

export interface Rehearsal {
  candidate: Build
  range: Range
  scratch: string
  migration?: { plan: UpgradePlan; records: ReadRecord[] }
}

export const buildTools = { prepare, smoke, probe }

export async function rehearse<T>(
  install: Installation,
  update: Update,
  run: (verified: Rehearsal) => Promise<T>,
  signal?: AbortSignal,
  tools = buildTools,
) {
  const { range } = update
  const plan = 'assessment' in update ? update : undefined
  if (plan && (!plan.assessment.complete || plan.assessment.decisions.length))
    throw new Error('This plan needs an owner decision before it can run.')
  await recheck(install, range)
  return temporary(install, async (scratch) =>
    withCandidate(
      install,
      range.target,
      scratch,
      async (code) => {
        const book = path.join(scratch, 'book')
        const candidate = build(install, code, path.join(scratch, 'new'), book)
        await tools.prepare(candidate, signal)
        const verified: Rehearsal = { candidate, range, scratch }
        if (plan) {
          const original = build(install, install.code, path.join(scratch, 'old'), book)
          const files = await scan(install.notebook, book, signal)
          if (fingerprint(files) !== plan.before) throw new NotebookChanged()
          const before = await tools.probe(original, signal)
          await applyPlanEdits(install, plan, book, signal)
          if (fingerprint(await scan(book, undefined, signal)) !== plan.after)
            throw new Error('The rehearsal changed unrelated content.')
          await tools.smoke(candidate, signal)
          const records = await tools.probe(candidate, signal)
          await verifyRecords(book, before, records, plan.edits)
          verified.migration = { plan, records }
        } else {
          await tools.smoke(candidate, signal)
        }
        if (await gitText(code, 'status', '--porcelain'))
          throw new Error('The candidate changed its source or lockfiles.')
        signal?.throwIfAborted()
        return run(verified)
      },
      signal,
    ),
  )
}
