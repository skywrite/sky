import { Hono } from 'hono'
import { z } from 'zod'
import {
  AutomationSetupRequestSchema,
  type AutomationSetupRequest,
  type AutomationSetupResponse,
} from '#lib/automations/setupTypes.ts'
import {
  AutomationTrialRequestSchema,
  SampleSourceEntrySchema,
  type AutomationTrialRequest,
  type AutomationTrialResult,
} from '#lib/automations/trial.ts'
import type { DictationNames } from '#lib/dictation/names.ts'
import type { AutomationCommandStep } from '#shared/models/Automation/mod.ts'
import { createDictationRoutes } from '../day/dictation.ts'
import { AutomationSetupSchema, setupFromDraft, type AutomationCommand, type AutomationSetup } from './configure.ts'
import { AutomationDraftError, AutomationDraftSchema, type AutomationDraftStore } from './drafts.ts'

/**
 * Automations — the machine's own jobs, read for the page at /automations.
 *
 * The page's data is one report: every charter in the notebook automations/
 * folder with its trigger, state and last run, plus the charters that could
 * not be read. It is the same picture `automations:status` prints, and the
 * production host builds it by running that command in-process, so the CLI
 * and the page can never disagree. Command selection and conversational setup
 * produce durable draft proposals; revision-bound approval makes the reviewed
 * charter real.
 */

/** Whether a run changed anything — `nothing` is a result, not a failure */
export type AutomationOutcome = 'acted' | 'nothing' | 'failed'

export interface AutomationLastRun {
  /** `YYYY-MM-DD HH:MM` on the absolute frame */
  utc: string
  /** `YYYY-MM-DD HH:MM` on the charter's own clock */
  clock: string
  outcome: AutomationOutcome
  /** The firing this run answered, e.g. "EVERY-WEEKDAY 09:30" */
  target?: string
  /** Minutes between that firing and the run starting */
  lateMinutes?: number
  /** Failure detail, or a short note about what was done */
  message?: string
}

export interface AutomationRow {
  name: string
  kind?: 'personal' | 'system'
  /** Command names summarized for display; execution uses the command list. */
  run: string
  commands?: AutomationCommandStep[]
  /** The trigger as written: "every 5m", "EVERY-WEEKDAY 07:15", "06:00, 11:00" */
  trigger: string
  /** "elapsed" for every:, else the zone — "local" or an IANA name */
  frame: string
  state: 'active' | 'paused' | 'expired'
  /** Owed a firing right now — the runner picks it up within a tick */
  due: boolean
  /** The charter body, verbatim */
  brief: string
  /** Frontmatter keys nothing reads — each one is probably a typo */
  unknownKeys: string[]
  /** The charter's path relative to the automations directory */
  file: string
  managed?: boolean
  /** Recent runs, newest first, from the bounded ledger */
  runs: AutomationLastRun[]
  lastRun?: AutomationLastRun
}

export interface AutomationsReport {
  rows: AutomationRow[]
  /** Charters that could not be read, with the reason a person can fix */
  charterErrors: { path: string; error: string }[]
  /** Set when the run-state file was unusable; every charter then reads as never run */
  stateError?: string
  /** Where the charters live */
  dir: string
}

/** What one forced run amounted to */
export interface RunNowReport {
  outcome: AutomationOutcome
  message?: string
}

/** A model-drafted charter: validated, summarized, and not yet written */
export interface DraftReport {
  name: string
  contents: string
  run: string
  commands?: AutomationCommandStep[]
  trigger: string
  frame: string
  brief: string
  revised: boolean
  args?: Record<string, unknown>
  until?: string
}

export type CreateOutcome = { kind: 'created' } | { kind: 'exists' } | { kind: 'invalid'; message: string }
export type SaveOutcome = { kind: 'saved' } | { kind: 'missing' } | { kind: 'invalid'; message: string }

export interface AutomationsRoutesOptions {
  commands: () => Promise<AutomationCommand[]>
  configuration: (name: string) => Promise<AutomationSetup | null>
  preview: (setup: AutomationSetup) => Promise<DraftReport>
  /** The report, built fresh — production runs automations:status, tests script it */
  status: () => Promise<AutomationsReport>
  /** Reads a discovered charter by identity, including managed files outside the notebook. */
  readCharter?: (name: string) => Promise<string | null>
  /** Flip a charter's status: line; false when no charter has that name */
  setStatus: (name: string, status: 'active' | 'paused') => Promise<boolean>
  /**
   * Run one charter now, whether or not it is due — automations:run without a
   * stamp, so a forced run never moves the schedule. Null when no charter has
   * that name; a run that failed is a report, not an error.
   */
  runNow: (name: string, expectedRevision?: string) => Promise<RunNowReport | null>
  /**
   * Draft a charter from a plain-words request — automations:draft, a model
   * call away. With `revise`, rewrites that existing charter instead. Throws
   * with a person-readable message when the draft cannot be produced.
   */
  draft: (request: string, revise?: string) => Promise<DraftReport>
  /** Client-independent conversational setup turn backed by ChatEngine. */
  setup?: (input: AutomationSetupRequest, signal?: AbortSignal) => Promise<AutomationSetupResponse>
  /** Safe trial runner: isolates outputs, suppresses writes/ledger/schedule mutations, reports untested steps. */
  trial?: (input: AutomationTrialRequest, signal?: AbortSignal) => Promise<AutomationTrialResult>
  /** Durable draft storage, revision checks, discard tombstones, and revision-bound approval. */
  drafts?: AutomationDraftStore
  /** Write a drafted charter as a new file; never overwrites */
  create: (name: string, contents: string, operationId?: string) => Promise<CreateOutcome>
  /** Overwrite one existing charter with revised contents */
  save: (name: string, contents: string, operationId?: string, expectedRevision?: string) => Promise<SaveOutcome>
}

function handleDraftError(err: unknown): { status: 400 | 404 | 409 | 500 | 503; message: string } {
  if (err instanceof AutomationDraftError) return { status: err.status, message: err.message }
  if (err instanceof z.ZodError) return { status: 400, message: err.issues.map((issue) => issue.message).join('; ') }
  return { status: 500, message: err instanceof Error ? err.message : String(err) }
}

export function createAutomationRoutes(options: AutomationsRoutesOptions, dictation?: DictationNames): Hono {
  const app = new Hono()

  app.route('/', createDictationRoutes(null, undefined, dictation))

  app.get('/automation/:name/file', async (c) => {
    try {
      const contents = await options.readCharter?.(c.req.param('name'))
      return contents == null ? c.json({ message: 'The automation no longer exists.' }, 404) : c.text(contents)
    } catch {
      return c.json({ message: 'The automation file could not be read.' }, 500)
    }
  })

  app.get('/commands', async (c) => {
    try {
      return c.json(await options.commands())
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  app.get('/automation/:name/configuration', async (c) => {
    try {
      const setup = await options.configuration(c.req.param('name'))
      return setup ? c.json(setup) : c.json({ message: 'The automation no longer exists.' }, 404)
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  app.post('/preview', async (c) => {
    const parsed = AutomationSetupSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: parsed.error.issues.map((issue) => issue.message).join('; ') }, 400)
    try {
      return c.json(await options.preview(parsed.data))
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  app.post('/setup', async (c) => {
    if (!options.setup) return c.json({ message: 'Conversational setup is unavailable on this host.' }, 501)
    const parsed = AutomationSetupRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: parsed.error.issues.map((issue) => issue.message).join('; ') }, 400)
    try {
      return c.json(await options.setup(parsed.data, c.req.raw.signal))
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 502)
    }
  })

  app.post('/trial', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!options.trial) return c.json({ message: 'Safe trial runs are unavailable on this host.' }, 501)
    const parsed = AutomationTrialRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: parsed.error.issues.map((issue) => issue.message).join('; ') }, 400)
    try {
      return c.json(await options.trial(parsed.data, c.req.raw.signal))
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 502)
    }
  })

  app.post('/automation/:name/trial', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!options.trial) return c.json({ message: 'Safe trial runs are unavailable on this host.' }, 501)
    const name = c.req.param('name')
    const body = (await c.req.json().catch(() => ({}))) as { sampleSources?: unknown }
    const sampleParsed =
      body?.sampleSources !== undefined
        ? z.array(SampleSourceEntrySchema).max(30).safeParse(body.sampleSources)
        : { success: true as const, data: undefined }
    if (!sampleParsed.success) {
      return c.json({ message: sampleParsed.error.issues.map((issue) => issue.message).join('; ') }, 400)
    }
    try {
      const contents = await options.readCharter?.(name)
      if (!contents) return c.json({ message: `No automation named "${name}".` }, 404)
      return c.json(
        await options.trial(
          {
            name,
            contents,
            revising: true,
            ...(sampleParsed.data ? { sampleSources: sampleParsed.data } : {}),
          },
          c.req.raw.signal,
        ),
      )
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 502)
    }
  })

  app.get('/drafts', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!options.drafts) return c.json([])
    try {
      return c.json(await options.drafts.list())
    } catch (err) {
      const failure = handleDraftError(err)
      return c.json({ message: failure.message }, failure.status)
    }
  })

  app.get('/drafts/:id', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!options.drafts) return c.json({ empty: true })
    try {
      return c.json(await options.drafts.get(c.req.param('id')))
    } catch (err) {
      const failure = handleDraftError(err)
      return c.json({ message: failure.message }, failure.status)
    }
  })

  app.post('/drafts', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!options.drafts) return c.json({ message: 'Durable drafts are unavailable on this host.' }, 501)
    const parsed = z
      .object({ revision: z.number().int().nonnegative(), data: AutomationDraftSchema })
      .safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: parsed.error.issues.map((issue) => issue.message).join('; ') }, 400)
    try {
      return c.json(await options.drafts.save(parsed.data.data, parsed.data.revision))
    } catch (err) {
      const failure = handleDraftError(err)
      return c.json({ message: failure.message }, failure.status)
    }
  })

  app.post('/drafts/:id/discard', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!options.drafts) return c.json({ message: 'Durable drafts are unavailable on this host.' }, 501)
    const parsed = z
      .object({ revision: z.number().int().nonnegative() })
      .safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: parsed.error.issues.map((issue) => issue.message).join('; ') }, 400)
    try {
      return c.json(await options.drafts.discard(c.req.param('id'), parsed.data.revision))
    } catch (err) {
      const failure = handleDraftError(err)
      return c.json({ message: failure.message }, failure.status)
    }
  })

  app.post('/drafts/:id/trial', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!options.drafts || !options.trial) {
      return c.json({ message: 'Safe draft trials are unavailable on this host.' }, 501)
    }
    const id = c.req.param('id')
    const body = (await c.req.json().catch(() => ({}))) as { sampleSources?: unknown }
    const sampleParsed =
      body?.sampleSources !== undefined
        ? z.array(SampleSourceEntrySchema).max(30).safeParse(body.sampleSources)
        : { success: true as const, data: undefined }
    if (!sampleParsed.success) {
      return c.json({ message: sampleParsed.error.issues.map((issue) => issue.message).join('; ') }, 400)
    }
    try {
      const opening = await options.drafts.get(id)
      if ('empty' in opening) return c.json({ message: 'This draft has no saved proposal to try yet.' }, 404)
      if ('automationName' in opening) {
        return c.json({ message: 'This draft was already approved. Try the saved automation instead.' }, 409)
      }
      const proposal = opening.data.proposal
      if (!proposal) return c.json({ message: 'This draft does not have a valid proposal to try yet.' }, 400)
      return c.json(
        await options.trial(
          {
            name: proposal.name,
            contents: proposal.contents,
            revising: Boolean(opening.data.revise),
            ...(opening.data.sources.setupOnly.length ? { setupOnlySources: opening.data.sources.setupOnly } : {}),
            ...(sampleParsed.data ? { sampleSources: sampleParsed.data } : {}),
          },
          c.req.raw.signal,
        ),
      )
    } catch (err) {
      const failure = handleDraftError(err)
      return c.json({ message: failure.message }, failure.status)
    }
  })

  app.post('/drafts/:id/approve', async (c) => {
    c.header('Cache-Control', 'no-store')
    if (!options.drafts) return c.json({ message: 'Durable drafts are unavailable on this host.' }, 501)
    const parsed = z.object({ revision: z.number().int().positive() }).safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: parsed.error.issues.map((issue) => issue.message).join('; ') }, 400)
    const id = c.req.param('id')
    try {
      const result = await options.drafts.approve(id, parsed.data.revision, async (draft, proposal) => {
        const operationId = `draft:${id}:r${parsed.data.revision}`
        if (draft.revise) {
          const outcome = await options.save(draft.revise, proposal.contents, operationId)
          if (outcome.kind === 'missing') throw new AutomationDraftError(`No automation named "${draft.revise}".`, 404)
          if (outcome.kind === 'invalid') throw new AutomationDraftError(outcome.message, 400)
          return { name: draft.revise, revised: true }
        }
        const outcome = await options.create(proposal.name, proposal.contents, operationId)
        if (outcome.kind === 'exists') {
          throw new AutomationDraftError(`A charter named "${proposal.name}" already exists.`, 409)
        }
        if (outcome.kind === 'invalid') throw new AutomationDraftError(outcome.message, 400)
        return { name: proposal.name, revised: false }
      })
      return c.json(result)
    } catch (err) {
      const failure = handleDraftError(err)
      return c.json({ message: failure.message }, failure.status)
    }
  })

  app.get('/status', async (c) => {
    try {
      return c.json(await options.status())
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  app.post('/automation/:name/status', async (c) => {
    const name = c.req.param('name')
    const body = (await c.req.json().catch(() => null)) as { status?: unknown } | null
    const status = body?.status
    if (status !== 'active' && status !== 'paused') {
      return c.json({ message: 'status must be "active" or "paused"' }, 400)
    }
    try {
      const found = await options.setStatus(name, status)
      if (!found) return c.json({ message: `No automation named "${name}".` }, 404)
      return c.json({ ok: true })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  app.post('/automation/:name/run', async (c) => {
    const name = c.req.param('name')
    try {
      const report = await options.runNow(name)
      if (!report) return c.json({ message: `No automation named "${name}".` }, 404)
      return c.json(report)
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  app.post('/draft', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { request?: unknown; revise?: unknown } | null
    const request = typeof body?.request === 'string' ? body.request.trim() : ''
    const revise = typeof body?.revise === 'string' && body.revise ? body.revise : undefined
    if (!request) return c.json({ message: 'Missing required field: request' }, 400)
    try {
      const draft = await options.draft(request, revise)
      const setup = setupFromDraft(draft)
      return c.json({
        ...draft,
        commands: setup.commands,
        args: setup.commands.length === 1 ? setup.commands[0]!.args : undefined,
        until: setup.until,
        setup,
      })
    } catch (err) {
      // The drafter is a model call away; its failure is upstream of this route.
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 502)
    }
  })

  app.post('/create', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown
      contents?: unknown
      operationId?: unknown
    } | null
    const name = typeof body?.name === 'string' ? body.name : ''
    const contents = typeof body?.contents === 'string' ? body.contents : ''
    const operationId =
      typeof body?.operationId === 'string' && body.operationId.trim() ? body.operationId.trim() : undefined
    if (!name || !contents) return c.json({ message: 'Missing required fields: name, contents' }, 400)
    try {
      const outcome = await options.create(name, contents, operationId)
      if (outcome.kind === 'exists') return c.json({ message: `A charter named "${name}" already exists.` }, 409)
      if (outcome.kind === 'invalid') return c.json({ message: outcome.message }, 400)
      return c.json({ ok: true })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  app.post('/automation/:name/save', async (c) => {
    const name = c.req.param('name')
    const body = (await c.req.json().catch(() => null)) as { contents?: unknown; operationId?: unknown } | null
    const contents = typeof body?.contents === 'string' ? body.contents : ''
    const operationId =
      typeof body?.operationId === 'string' && body.operationId.trim() ? body.operationId.trim() : undefined
    if (!contents) return c.json({ message: 'Missing required field: contents' }, 400)
    try {
      const outcome = await options.save(name, contents, operationId)
      if (outcome.kind === 'missing') return c.json({ message: `No automation named "${name}".` }, 404)
      if (outcome.kind === 'invalid') return c.json({ message: outcome.message }, 400)
      return c.json({ ok: true })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  return app
}
