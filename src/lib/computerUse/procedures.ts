import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { missing, readJson, withProcessLockAt, writeJson } from '#lib/jobs/files.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { digest } from './files.ts'
import { LocalBlock, type Selection } from './mac/protocol.ts'
import type { Condition, Observation, Step } from './operator/contract.ts'
import { extractRecipe, previewRecipe, recipe, type Recipe } from './operator/recipe.ts'
import type { ComputerRequest } from './request.ts'

const template = z
  .object({
    version: z.number().int().positive(),
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/),
    app: z.literal('TextEdit'),
    heading: z.enum(['revision', 'rev', 'version']),
    download: z.boolean(),
    steps: z.tuple([z.literal('match'), z.literal('render'), z.literal('check'), z.literal('publish')]),
  })
  .strict()
const desktop = template.pick({ name: true, version: true }).extend({ recipe })
const definition = z.union([template, desktop])
type Procedure = z.infer<typeof definition>
const stats = z
  .object({
    successes: z.number().int().nonnegative(),
    failures: z.number().int().nonnegative(),
    preview: z.object({ key: z.string(), at: z.number() }).optional(),
    pauses: z.number().int().nonnegative().default(0),
    disabled: z.boolean().default(false),
    baselineMs: z.number().optional(),
    lastMs: z.number().optional(),
    approved: z.string(),
  })
  .strict()

/** Definitions contain no user values, grants, paths or input commands. Approval and previews stay local. */
export class Procedures {
  constructor(
    private readonly root: string,
    private readonly now = epochMillisecondsNow,
  ) {}
  private paths(name: string, version: number) {
    const dir = path.join(this.root, 'procedures', template.shape.name.parse(name))
    template.shape.version.parse(version)
    return {
      dir,
      lock: path.join(dir, 'lock'),
      file: path.join(dir, version + '.json'),
      state: path.join(dir, version + '.state.json'),
    }
  }
  async list() {
    const root = path.join(this.root, 'procedures')
    const names = await readdir(root, { withFileTypes: true }).catch((error) => {
      if (missing(error)) return []
      throw error
    })
    const records: {
      name: string
      version: number
      ready: boolean
      successes: number
      pauses: number
      lastMs?: number
      baselineMs?: number
    }[] = []
    for (const entry of names) {
      if (!entry.isDirectory() || !template.shape.name.safeParse(entry.name).success) continue
      const { dir } = this.paths(entry.name, 1)
      for (const file of await readdir(dir)) {
        if (!/^[1-9]\d*\.json$/.test(file)) continue
        const version = Number.parseInt(file, 10)
        const paths = this.paths(entry.name, version)
        const spec = definition.safeParse(await readJson(paths.file)).data
        const state = stats.safeParse(await readJson(paths.state)).data
        const valid =
          !!spec &&
          !!state &&
          spec.name === entry.name &&
          spec.version === version &&
          state.approved === digest(JSON.stringify(spec))
        records.push({
          name: entry.name,
          version,
          ready: valid && !state?.disabled && (state?.failures ?? 0) < 2,
          successes: state?.successes ?? 0,
          pauses: state?.pauses ?? 0,
          lastMs: state?.lastMs,
          baselineMs: state?.baselineMs,
        })
      }
    }
    return records.sort((a, b) => a.name.localeCompare(b.name) || b.version - a.version)
  }
  async disable(name: string, version: number) {
    const paths = this.paths(name, version)
    await withProcessLockAt(paths.lock, async () => {
      const prior = stats.parse(await readJson(paths.state))
      const spec = definition.parse(await readJson(paths.file))
      if (spec.name !== name || spec.version !== version) throw new LocalBlock('Check the name and version.')
      await writeJson(paths.state, { ...prior, preview: undefined, disabled: true })
    })
  }
  async offer(
    name: string,
    selected: Selection,
    download: boolean,
    review: (text: string) => Promise<void>,
    baselineMs?: number,
  ) {
    if (!selected.heading || selected.app !== 'TextEdit')
      throw new LocalBlock('This document does not expose a reusable revision label.')
    const heading = selected.heading
    return this.save(name, baselineMs, review, (version, old) => {
      if (old && 'recipe' in old) throw new LocalBlock('This name belongs to a desktop task. Choose a new export name.')
      const record: Procedure = {
        version,
        name,
        app: 'TextEdit',
        heading,
        download,
        steps: ['match', 'render', 'check', 'publish'],
      }
      return {
        record,
        description: [
          old
            ? 'Prior version ' +
              old.version +
              ' used ' +
              old.heading +
              ' and ' +
              (old.download ? 'required a verified download.' : 'accepted locally chosen text.')
            : '',
          'Match one TextEdit document by ID and ' +
            heading +
            '. ' +
            (download ? 'Require a verified download.' : 'Use locally selected text.'),
          'Render a plain text PDF. Check the full text, publish to a free Desktop filename and reopen it.',
        ],
      }
    })
  }

  async offerTask(
    name: string,
    steps: Step[],
    view: Observation,
    goals: Condition[],
    review: (text: string) => Promise<void>,
    baselineMs: number,
  ) {
    const { definition: recipe, labels } = extractRecipe(steps, view, goals)
    return this.save(name, baselineMs, review, (version, old) => {
      if (old && (!('recipe' in old) || old.recipe.bundle !== recipe.bundle))
        throw new LocalBlock('Use a new procedure name for a different app or workflow.')
      const before = old && 'recipe' in old ? old.recipe.steps : []
      const changes = Array.from({ length: Math.max(before.length, recipe.steps.length) }, (_, i) => {
        const prefix = !before[i]
          ? 'New'
          : !recipe.steps[i]
            ? 'Remove'
            : JSON.stringify(before[i]) === JSON.stringify(recipe.steps[i])
              ? 'Keep'
              : 'Change'
        return prefix + ' step ' + (i + 1) + ' · ' + (labels[i] ?? before[i]!.verb)
      })
      return {
        record: { name, version, recipe },
        description: [
          'Use ' + view.app + ' (' + view.bundle + '). Check all results again in the same window.',
          ...changes,
          'Only the step definitions and control fingerprints are saved. Supply new text inputs for each run.',
        ],
      }
    })
  }

  private async save(
    name: string,
    baselineMs: number | undefined,
    review: (text: string) => Promise<void>,
    build: (version: number, old?: Procedure) => { record: Procedure; description: string[] },
  ) {
    const base = this.paths(name, 1)
    const latest = path.join(base.dir, 'latest.json')
    const prior = z
      .number()
      .int()
      .nonnegative()
      .parse((await readJson(latest)) ?? 0)
    const version = prior + 1
    const paths = this.paths(name, version)
    const old = prior ? definition.parse(await readJson(this.paths(name, prior).file)) : undefined
    if (old && (old.name !== name || old.version !== prior))
      throw new LocalBlock('Choose the exact procedure name or use a new one.')
    const result = build(version, old)
    const record = definition.parse(result.record)
    await review(
      [
        'Save ' + name + ' version ' + version + ' for future review and reuse?',
        ...result.description,
        'Each run needs a preview and fresh local approval. Stop on changed controls, content or destination.',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    await withProcessLockAt(paths.lock, async () => {
      if (((await readJson(latest)) ?? 0) !== prior || (await readJson(paths.file)))
        throw new LocalBlock('The procedure changed during review. Review the newest version.')
      await writeJson(paths.file, record, 2)
      await writeJson(paths.state, { successes: 0, failures: 0, baselineMs, approved: digest(JSON.stringify(record)) })
      await writeJson(latest, version)
    })
    return version
  }
  async resolve(request: ComputerRequest, selected: Selection | Observation, planId?: string) {
    if (!request.procedure || !request.version) return
    const { lock, file, state } = this.paths(request.procedure, request.version)
    const preview = request.action === 'preview' || (request.action === 'task' && request.mode !== 'background')
    let replay: Recipe | undefined
    let summary = ''
    const key = digest(
      JSON.stringify([
        'controls' in selected
          ? [
              selected.scope,
              selected.bundle,
              request.objective,
              request.inputs ?? [],
              selected.controls.map(({ role, label, parent, value, selected, enabled }) => [
                role,
                label,
                parent,
                value,
                selected,
                enabled,
              ]),
            ]
          : selected.digest,
        selected.configuration,
        request.documentId,
        request.revision,
        request.output,
        request.downloadCall,
        planId,
      ]),
    )
    const start = performance.now()
    const problem = await withProcessLockAt(lock, async () => {
      const spec = definition.parse(await readJson(file))
      const current = stats.parse(await readJson(state))
      if (
        spec.version !== request.version ||
        spec.name !== request.procedure ||
        current.approved !== digest(JSON.stringify(spec))
      )
        return 'This version changed. Review a replacement after a manual run.'
      if (current.disabled) return 'This version is disabled. Review a repaired version after a manual run.'
      if (current.failures >= 2)
        return 'This version paused after repeated failures. Save a repaired version from a checked manual run.'
      if ('recipe' in spec && 'controls' in selected) {
        try {
          replay = spec.recipe
          summary = previewRecipe(spec.recipe, selected, request.inputs ?? [])
        } catch (error) {
          await writeJson(state, {
            ...current,
            preview: undefined,
            failures: current.failures + 1,
            pauses: current.pauses + 1,
          })
          return error instanceof LocalBlock ? error.message : 'Check the procedure and selected window.'
        }
      } else if ('recipe' in spec || 'controls' in selected) {
        return 'Choose a procedure for this kind of task.'
      } else if (
        !selected.digest ||
        spec.app !== selected.app ||
        spec.heading !== selected.heading ||
        spec.download !== !!request.downloadCall
      ) {
        await writeJson(state, {
          ...current,
          preview: undefined,
          failures: current.failures + 1,
          pauses: current.pauses + 1,
        })
        return 'The document, revision label or source changed. Check the selected window and preview again.'
      }
      const now = this.now()
      if (
        !preview &&
        (current.preview?.key !== key || current.preview.at > now || now - current.preview.at > 300_000)
      ) {
        await writeJson(state, { ...current, pauses: current.pauses + 1 })
        if (replay)
          return 'Preview this version in inspect mode with the same window, objective and inputs within five minutes.'
        return 'Preview this version with the same document, revision and destination within five minutes of exporting.'
      }
      await writeJson(state, { ...current, preview: preview ? { key, at: now } : undefined })
      return undefined
    })
    if (problem) throw new LocalBlock(problem)
    return {
      replay,
      summary,
      recheck: async () => {
        const current = stats.parse(await readJson(state))
        const spec = definition.parse(await readJson(file))
        if (
          current.disabled ||
          current.failures >= 2 ||
          spec.name !== request.procedure ||
          spec.version !== request.version ||
          current.approved !== digest(JSON.stringify(spec))
        )
          throw new LocalBlock('This procedure changed. Preview a reviewed version again.')
      },
      record: async (success: boolean) =>
        withProcessLockAt(lock, async () => {
          const current = stats.parse(await readJson(state))
          await writeJson(state, {
            ...current,
            lastMs: Math.round(performance.now() - start),
            pauses: current.pauses + (success ? 0 : 1),
            successes: current.successes + (success ? 1 : 0),
            failures: success ? 0 : current.failures + 1,
          })
        }),
    }
  }
}
