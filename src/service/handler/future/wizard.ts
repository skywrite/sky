import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { DecidedAnswers, DecidingAnswers } from '#lib/decisionWizard/answers.ts'
import { actionBlocker, nextQuestion, stepAfterWork, stepFor } from '#lib/decisionWizard/flow.ts'
import { addSources, markReviewed, verification, verificationTodo } from '#lib/decisionWizard/followUp.ts'
import { decisionFacts, eligible, followUp, type ResearchSource } from '#lib/decisionWizard/guidance.ts'
import { suggestedAssumptions } from '#lib/decisionWizard/overview.ts'
import type { DecidedPlan, DecidingPlan, Find } from '#lib/decisionWizard/plan.ts'
import { decidedRecord, decidingRecord, type DecisionRecord, recordMarkdown } from '#lib/decisionWizard/record.ts'
import { chosenOptions } from '#lib/decisionWizard/screens.ts'
import type { FindsView, WizardSaved, WizardSession, WizardSummary } from '#lib/decisionWizard/session.ts'
import type { DecisionThinking } from '#lib/decisionWizard/think.ts'
import { decisionThreadId } from '#lib/decisionWizard/thread.ts'
import { inOwnWords } from '#lib/decisionWizard/wire.ts'
import { withProcessLock } from '#lib/jobs/files.ts'
import { atomicWrite } from '#lib/outbox/files.ts'
import { readTextFile } from '#shared/fs/mod.ts'
import { epochMillisecondsNow, type PlainDate } from '#universal/dates/nbdt/mod.ts'
import { hold } from '../../activity.ts'
import type { DecisionCommands } from './decisionCommands.ts'
import { clearAssessment, guideProgress, ownQuestion, visibleAnswers, WorkInput } from './guidance.ts'
import type { FutureNotebook } from './store.ts'
import { FutureError, type FutureWeighing } from './types.ts'

/**
 * The decision wizard's server side: the runs in progress, Sky's thinking for
 * each, and the writes a run ends in.
 *
 * A run is Sky's working state, kept as one JSON file in the state folder. A
 * decision being made is also written to the notebook as an open decision
 * once the person moves past the first step, and rewritten at each step.
 * Saving at the end settles it, and adds the to-dos they asked for and one
 * on each day they chose to look back. A decision already made is
 * written once, when it is saved.
 *
 * Thinking takes minutes, so it runs in the background and the page reads the
 * run to see where it stands. A run outlives the page, the tab and a service
 * restart; a think that a restart cut short is reported as such and can be
 * started again.
 */

const StartInput = z.object({
  statement: z.string().trim().min(1, 'Say what the decision is, in your own words.').max(2000),
  why: z.string().trim().max(600).nullish(),
  decided: z.boolean(),
})
const ProgressInput = z.object({
  editId: z.uuid().optional(),
  answers: z.record(z.string(), z.unknown()),
  step: z.string().max(40).nullable(),
  /** The person is leaving the step or the page: the notebook's copy is brought up to date now */
  now: z.boolean().optional(),
})
const FollowUpInput = z.object({ kind: z.enum(['todo', 'reviewed']), at: z.number().int().nonnegative() })
const AddInput = z.object({
  kind: z.enum(['option', 'want']),
  text: z.string().trim().min(1, 'Say what to add.').max(600),
  /** An option typed in at the call: once Sky has worked it out, it is the call */
  call: z.boolean().optional(),
  /** Why, in the person's own words; kept beside the call */
  because: z.string().trim().max(2000).optional(),
})
const RewordInput = z.object({ text: z.string().trim().min(1, 'Say the decision in your own words.').max(2000) })

/** A run's answers are a few kilobytes; anything far larger is not this page talking. */
const MAX_ANSWERS = 200_000
/** Run ids are opaque job ids in Sky's state folder, not notebook records, so they carry no date or title. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const INTERRUPTED = 'Sky was interrupted before it finished thinking. Start it again.'
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Keep idle tabs valid across identical flushes, elapsed time updates and writes to the open Markdown file. */
const editableState = ({ status, statement, plan, answers, step, work, adding }: WizardSession) => ({
  status,
  statement,
  plan,
  answers,
  step,
  work,
  adding,
})

export interface DecisionWizardOptions {
  /** Where runs are kept: Sky's own state, outside the notebook */
  dir: string
  thinking: DecisionThinking
  commands: DecisionCommands
  notebook: () => FutureNotebook | null
  today: () => Promise<PlainDate>
  /** The run's decision is now in the notebook under this name: a chat about the decision can point to it */
  filed?: (run: string, name: string) => Promise<void>
  /** The notebook path the run's chat was filed at, once it has been closed and filed */
  chatFiledAt?: (run: string) => Promise<string | null>
}

export class DecisionWizard {
  /** Thinking that is running in this process, by run id (`<id>:add` for a typed-in option or want) */
  private readonly running = new Set<string>()
  /** One write at a time per run: the think reports progress while the page saves answers */
  private readonly queues = new Map<string, Promise<unknown>>()
  /** One write at a time to a run's open decision in the notebook */
  private readonly filing = new Map<string, Promise<void>>()
  private finding = false

  constructor(private readonly options: DecisionWizardOptions) {}

  private file(id: string, kind: 'json' | 'evidence.md' = 'json'): string {
    if (!ID.test(id)) throw new FutureError('That wizard does not exist.', 404)
    return path.join(this.options.dir, 'runs', `${id}.${kind}`)
  }

  private async load(id: string): Promise<WizardSession> {
    const file = this.file(id)
    try {
      const session = JSON.parse(await readFile(file, 'utf8')) as WizardSession
      session.revision ??= 0
      return session
    } catch {
      throw new FutureError('That wizard is gone. It may have been saved or discarded in another tab.', 404)
    }
  }

  /** Change a run under its queue, so a progress report and a saved answer never overwrite each other. */
  private change(
    id: string,
    edit: (session: WizardSession) => WizardSession | void,
    editId?: string,
  ): Promise<WizardSession> {
    const next = (this.queues.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const session = await this.load(id)
        const before = structuredClone(editableState(session))
        const changed = edit(session) ?? session
        if (!isDeepStrictEqual(before, editableState(changed))) {
          changed.revision++
          changed.lastEdit = editId
        }
        await mkdir(path.dirname(this.file(id)), { recursive: true })
        await atomicWrite(this.file(id), JSON.stringify(changed, null, 2))
        return changed
      })
    this.queues.set(id, next)
    return next
  }

  /** Model calls run outside the lock. Publishing a result cannot race a tab's revision check and write. */
  private publish(id: string, edit: (session: WizardSession) => void, syncOpen = false) {
    return this.withRun(id, async () => {
      const updated = await this.change(id, edit)
      if (syncOpen) await this.keepFiled(id, true).catch(() => {})
      return updated
    })
  }

  private titleOf(session: WizardSession): string {
    const { plan } = session
    if (!plan) return session.statement
    // Sky's suggested wording is an offer: the run keeps the person's own words until they choose one.
    if (plan.kind === 'decided') return (session.answers as DecidedAnswers).wording ?? session.statement
    return plan.frames[(session.answers as DecidingAnswers).frame ?? -1]?.title ?? session.statement
  }

  /** A run as the page should see it: thinking that this process is not doing was cut short. */
  private async settled(session: WizardSession): Promise<WizardSession> {
    const cut = session.status === 'thinking' && !this.running.has(session.id)
    const cutAdding = session.adding && !session.adding.error && !this.running.has(`${session.id}:add`)
    const cutWork = this.working(session) && !this.running.has(`${session.id}:work`)
    if (!cut && !cutAdding && !cutWork) return session
    return this.change(session.id, (current) => {
      if (cut && current.status === 'thinking')
        Object.assign(current, { status: 'failed', stage: null, error: INTERRUPTED })
      if (cutWork && current.work && !current.work.error) current.work.error = INTERRUPTED
      if (cutAdding && current.adding && !current.adding.error) current.adding.error = INTERRUPTED
    })
  }

  private think(id: string): void {
    this.running.add(id)
    const release = hold('thinking through a decision')
    void (async () => {
      try {
        const session = await this.load(id)
        const result = await this.options.thinking.plan(
          { statement: session.statement, why: session.why ?? undefined, decided: session.decided },
          (stage, read) => {
            void this.publish(id, (current) => {
              if (current.status === 'thinking') Object.assign(current, { stage, read: read ?? current.read })
            }).catch(() => {})
          },
        )
        await writeFile(this.file(id, 'evidence.md'), result.related)
        await this.publish(
          id,
          (current) =>
            void Object.assign(current, {
              status: 'ready',
              stage: null,
              since: null,
              error: null,
              plan: result.plan,
              read: result.read,
              answers: {},
              step: null,
            }),
        )
      } catch (error) {
        // A run discarded while Sky was thinking has no file left to report into.
        await this.publish(
          id,
          (current) =>
            void Object.assign(current, {
              status: 'failed',
              stage: null,
              error: `Sky could not think this through: ${said(error)}`,
            }),
        ).catch(() => {})
      } finally {
        this.running.delete(id)
        release()
      }
    })()
  }

  async start(input: unknown): Promise<WizardSession> {
    const { statement, why, decided } = StartInput.parse(input)
    const session: WizardSession = {
      revision: 0,
      id: crypto.randomUUID(),
      statement,
      why: why || null,
      decided,
      status: 'thinking',
      stage: 'reading',
      since: epochMillisecondsNow(),
      read: null,
      error: null,
      plan: null,
      answers: {},
      step: null,
      adding: null,
      open: null,
    }
    await mkdir(path.dirname(this.file(session.id)), { recursive: true })
    await writeFile(this.file(session.id), JSON.stringify(session, null, 2))
    this.think(session.id)
    return session
  }

  /**
   * Where to talk the decision through: the chat's own thread, and the file it was put in if it has been
   * closed and filed. A filed chat is reopened from its file, so the conversation carries on.
   */
  async chat(id: string): Promise<{ thread: string; filed: string | null }> {
    await this.load(id)
    const filed = await this.options.chatFiledAt?.(id).catch(() => null)
    return { thread: decisionThreadId(id), filed: filed ?? null }
  }

  async get(id: string): Promise<WizardSession> {
    return this.settled(await this.load(id))
  }

  /** Every run that was started and not finished, for the Decisions list. */
  async list(): Promise<WizardSummary[]> {
    return (await this.sessions()).map((session) => ({
      revision: session.revision,
      id: session.id,
      title: this.titleOf(session),
      ...nextQuestion(session),
      status: session.status,
      decided: session.decided,
      open: session.open,
    }))
  }

  private async sessions(): Promise<WizardSession[]> {
    const names = await readdir(path.join(this.options.dir, 'runs')).catch(() => [] as string[])
    const sessions: WizardSession[] = []
    for (const name of names.filter((file) => file.endsWith('.json')).sort()) {
      try {
        sessions.push(await this.settled(await this.load(name.slice(0, -'.json'.length))))
      } catch {
        // A file that is not a run is not listed.
      }
    }
    return sessions
  }

  /** Where the weighing of a decision is kept once its call is saved and its run is gone. */
  private weighedFile(name: string): string | null {
    return /^[\w.-]+$/.test(name) ? path.join(this.options.dir, 'weighed', `${name}.json`) : null
  }

  /**
   * How the options stood against what the person wants, for the decision's own page: from the run still open
   * on it, or as it stood the day the call was saved. Null for a decision that never went through the wizard.
   */
  async weighing(name: string): Promise<FutureWeighing | null> {
    for (const session of await this.sessions())
      if (session.open === name && session.plan?.kind === 'deciding')
        return {
          run: session.id,
          plan: session.plan,
          answers: visibleAnswers(session.answers as DecidingAnswers),
          ...nextQuestion(session),
        }
    const file = this.weighedFile(name)
    if (!file) return null
    try {
      const kept = JSON.parse(await readFile(file, 'utf8')) as Omit<FutureWeighing, 'run'>
      return kept.plan?.kind === 'deciding' ? { ...kept, run: null, answers: kept.answers ?? {} } : null
    } catch {
      return null
    }
  }

  /** Keep a direct save and a wizard in another tab from filing the same record twice. */
  async withRun<T>(id: string, work: () => Promise<T>): Promise<T> {
    return withProcessLock(`${this.file(id)}.lock`, work)
  }

  /** The notebook call can differ from the wizard's last leaning. Keep the original answers intact. */
  async recordSeparately(
    name: string,
    record: (category?: 'Personal' | 'Professional') => Promise<string[]>,
  ): Promise<string[]> {
    const runs = (await this.sessions()).filter((session) => session.open === name)
    if (!runs.length) return record()
    if (runs.length > 1)
      throw new FutureError(`More than one wizard is open for “${name}”. Review them before saving.`, 409)
    const id = runs[0]!.id
    return this.withRun(id, async () => {
      const session = await this.get(id)
      if (session.open !== name || this.working(session) || this.running.has(id) || this.running.has(`${id}:add`))
        throw new FutureError(`Sky is still working on “${name}”. Wait for it to finish and try again.`, 409)
      const { plan, answers } = session
      const weighed = this.weighedFile(name)
      const warnings = await record(answers.category ?? plan?.category)
      await this.filed(id, name, warnings)
      // An unsuccessful save leaves the wizard untouched. Never discard its only copy of the answers.
      try {
        if (!weighed || plan?.kind !== 'deciding') throw new Error('The wizard’s plan is unavailable.')
        await atomicWrite(weighed, JSON.stringify({ plan, answers, recordedSeparately: true }))
        await this.discard(id)
      } catch (error) {
        warnings.push(`“${name}” was saved, but Sky could not close its wizard. ${said(error)}`)
      }
      return warnings
    })
  }

  /** Keep the person's answers and the step they are on, so a reload or a later visit picks up there. */
  async progress(id: string, input: unknown): Promise<WizardSession> {
    const { answers, step, now, editId } = ProgressInput.parse(input)
    if (JSON.stringify(answers).length > MAX_ANSWERS) throw new FutureError('Those answers are too large to keep.')
    await this.change(
      id,
      (session) => {
        if (session.status !== 'ready') throw new FutureError('Sky is still thinking this through.', 409)
        if (this.working(session) || (session.adding && !session.adding.error))
          throw new FutureError('Sky is checking this decision. Wait for the result before editing it.', 409)
        const mine =
          session.plan?.kind === 'deciding' && session.plan.guide
            ? guideProgress(session.plan, session.answers as DecidingAnswers, answers, step)
            : answers
        session.answers = mine
        if (session.plan?.kind === 'deciding') {
          for (const [at, q] of (session.plan.guide?.questions ?? []).entries()) {
            const result = (mine as DecidingAnswers).checks?.[at]?.result
            if (result && result !== 'open') markReviewed(q)
          }
        }
        session.step = step && session.plan ? stepFor(session.plan, mine, step) : step
      },
      editId,
    )
    // The answers are kept either way; a notebook write that fails is retried at the next step.
    await this.keepFiled(id, now === true).catch(() => {})
    return this.load(id)
  }

  /**
   * Keep the notebook's copy in step with the wizard. A decision being made is
   * written as an open decision once the person moves past the first step, and
   * rewritten each time they move on, so it is a real record from the start:
   * listed under To Decide, pinned in every chat, and there to point to.
   *
   * If the person edits the file by hand, only Mark as decided can settle it without rebuilding their record.
   */
  private keepFiled(id: string, force = false): Promise<void> {
    const next = (this.filing.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const session = await this.load(id)
        const { plan } = session
        if (session.status !== 'ready' || plan?.kind !== 'deciding') return
        const answers = session.answers as DecidingAnswers
        const record = decidingRecord(plan, answers, true, session.statement)
        const { desiredOutcomes, record: sections } = recordMarkdown(record)
        if (!session.open) {
          const first = stepFor(plan, answers, null)
          const started = session.step !== null && session.step !== first && Object.keys(answers).length > 0
          if (!started) return
          const created = await this.options.commands.create({
            title: record.title,
            context: record.context,
            desiredOutcomes,
            record: sections || undefined,
            inForce: false,
            target: record.target ?? undefined,
            rel: this.refs(record),
            category: record.category,
            noEditor: true,
          })
          await this.noted(created.file)
          const text = await readTextFile(created.file).catch(() => null)
          await this.change(
            id,
            (current) => void Object.assign(current, { open: created.name, openText: text, openStep: session.step }),
          )
          await this.filed(id, created.name, [])
          return
        }
        const file = this.openFile(session)
        if (!file || session.openText == null) return
        // The overview can hold an entire investigation without changing steps.
        if (!force && session.openStep === session.step && session.step !== 'overview') return
        const written = await this.options.commands.update({
          file,
          title: record.title,
          context: record.context,
          desiredOutcomes,
          record: sections || undefined,
          target: record.target,
          rel: this.refs(record),
          expected: session.openText,
        })
        await this.change(
          id,
          (current) =>
            void Object.assign(current, { openText: written.edited ? null : written.text, openStep: session.step }),
        )
        if (!written.edited) await this.noted(file)
      })
    this.filing.set(id, next)
    return next
  }

  /** Like other wizard actions, the route holds the run lock across the revision check and the day write. */
  async followUp(id: string, input: unknown) {
    const { kind, at } = FollowUpInput.parse(input)
    const session = await this.ready(id)
    const { plan } = session
    const answers = session.answers as DecidingAnswers
    const q = plan.kind === 'deciding' && verification(plan, answers, at)
    if (!q || plan.kind !== 'deciding' || session.work || actionBlocker(plan, answers, 'investigate'))
      throw new FutureError('Select an open fact in Assumptions and Evidence to follow up.', 409)
    if (kind === 'reviewed') {
      markReviewed(q)
    } else {
      if (q.todo) return session
      const task = followUp(q, answers.checks?.[at])
      if (!task) throw new FutureError('Write what would settle this assumption before adding a to-do.')
      if (!session.open) throw new FutureError('Sky could not file this decision. Save it before linking a to-do.', 409)
      const day = (await this.options.today()).ymd
      try {
        await this.options.commands.addItem({
          task: verificationTodo(session.open, at, task),
          category: plan.category,
          when: day,
        })
      } catch (error) {
        throw new FutureError(`Could not add “${task}” to Today. Your answers are saved. ${said(error)}`, 503)
      }
      q.todo = { task, day }
    }
    return this.change(id, (current) => {
      if (current.plan?.kind === 'deciding' && current.plan.guide) current.plan.guide.questions[at] = q
    })
  }

  /** A completed verification is a reason to check the notebook, never a finding or a first step. */
  async verificationChanged(name: string, at: number, day: string, done: boolean) {
    const run = (await this.sessions()).find((s) => s.open === name)
    if (!run) return
    await this.withRun(run.id, async () => {
      const session = await this.get(run.id)
      const { plan } = session
      if (session.open !== name || plan?.kind !== 'deciding') return
      const q = plan.guide?.questions[at]
      if (!q?.todo || !!q.todo.completed === done) return
      const answers = session.answers as DecidingAnswers
      const check = done && !!verification(plan, answers, at)
      await this.change(run.id, (current) => {
        const todo = current.plan?.kind === 'deciding' && current.plan.guide?.questions[at]?.todo
        if (todo) {
          todo.completed = done ? day : undefined
          todo.review = check
        }
      })
      if (check && !session.work && !session.adding && !actionBlocker(plan, answers, 'investigate'))
        await this.work(run.id, { kind: 'recheck', at })
    })
  }

  /** Day Review sees only the outstanding tasks, never the person's private answers or the plan. */
  async trackedChecks() {
    const tracked = new Map<string, { at: number; belief: string; task: string; since: string }[]>()
    for (const { plan, answers, open } of await this.sessions()) {
      if (!open || plan?.kind !== 'deciding' || !plan.guide) continue
      const checks = plan.guide.questions.flatMap((q, at) =>
        q.todo && verification(plan, answers as DecidingAnswers, at)
          ? [{ at, belief: q.belief, task: q.todo.task, since: q.todo.day }]
          : [],
      )
      if (checks.length) tracked.set(open, checks)
    }
    return tracked
  }

  async foundEvidence(name: string, at: number, belief: string, day: string, sources: ResearchSource[]) {
    const run = (await this.sessions()).find((s) => s.open === name)
    if (!run) return
    await this.withRun(run.id, async () => {
      const session = await this.get(run.id)
      if (session.open !== name || session.work || session.adding || session.plan?.kind !== 'deciding') return
      const q = verification(session.plan, session.answers as DecidingAnswers, at)
      if (!q?.todo || q.belief !== belief || !addSources(q, sources, day)) return
      await this.change(run.id, (current) => {
        if (current.plan?.kind !== 'deciding' || !current.plan.guide) return
        current.plan.guide.questions[at] = q
        clearAssessment(current.plan, current.answers as DecidingAnswers)
        current.step = 'overview'
      })
      await this.keepFiled(run.id, true).catch(() => {})
    })
  }

  /** A follow-up is one background job against a stable set of answers. Other tabs cannot change it in flight. */
  async work(id: string, input: unknown): Promise<WizardSession> {
    const job = WorkInput.parse(input)
    const session = await this.change(id, (current) => {
      const { plan } = current
      if (
        current.status !== 'ready' ||
        plan?.kind !== 'deciding' ||
        !plan.guide ||
        current.adding ||
        this.working(current)
      )
        throw new FutureError('Wait for Sky to finish the current step before starting another.', 409)
      const answers = current.answers as DecidingAnswers
      const blocked = actionBlocker(plan, answers, job.kind === 'frontier' ? 'frontier' : 'investigate')
      if (blocked) throw new FutureError(blocked, 409)
      if ('inquiry' in job && job.inquiry?.option != null && !eligible(plan, answers).includes(job.inquiry.option))
        throw new FutureError('That option is no longer available. Choose another option.', 409)
      if ('inquiry' in job && job.inquiry?.fromPlan) {
        const inquiry = job.inquiry
        const suggested = suggestedAssumptions(plan, answers).some(
          (item) => item.hinge.belief.trim() === inquiry.belief && item.inquiry.option === inquiry.option,
        )
        if (!suggested)
          throw new FutureError('This suggestion has changed. Review the assumptions before continuing.', 409)
      }
      if (job.kind === 'frontier' && plan.guide.assessment) {
        current.step = stepAfterWork(plan, answers)
        return
      }
      if (job.kind === 'recheck') {
        if (!verification(plan, answers, job.at)) throw new FutureError('Select an open fact to check again.', 409)
      } else clearAssessment(plan, answers)
      if (job.kind === 'manual') {
        plan.guide.questions.push(ownQuestion(job.inquiry))
        current.step = stepAfterWork(plan, answers)
        delete current.work
      } else current.work = { ...job, since: epochMillisecondsNow() }
    })
    if (!session.work || job.kind === 'manual') return session
    const key = `${id}:work`
    this.running.add(key)
    const release = hold('checking a decision')
    void (async () => {
      try {
        const facts = decisionFacts(session.plan as DecidingPlan, session.answers as DecidingAnswers)
        const target = job.kind === 'recheck' ? facts.assumptions[job.at] : undefined
        const inquiry = target
          ? {
              recheck: true,
              belief: target.belief,
              kind: target.kind,
              impact: target.impact ?? '',
              option: target.option,
            }
          : job.kind === 'investigate'
            ? job.inquiry
            : undefined
        const result =
          job.kind === 'frontier'
            ? { assessment: await this.options.thinking.assess(facts) }
            : { question: await this.options.thinking.investigate(facts, inquiry) }
        const day = job.kind === 'recheck' ? (await this.options.today()).ymd : ''
        await this.publish(
          id,
          (current) => {
            const { plan } = current
            if (plan?.kind !== 'deciding' || !plan.guide)
              throw new Error('The decision has changed. Reload it and try again.')
            const answers = current.answers as DecidingAnswers
            if (result.assessment) {
              if (!facts.options.some((o) => o.eligible && o.id === result.assessment.pick))
                throw new Error('Frontier returned an option outside your shortlist. Try the assessment again.')
              // Store the answer that preceded the first valid recommendation, even if a later assessment differs.
              if (answers.beforeAssessment === undefined) answers.beforeAssessment = answers.call
              plan.guide.assessment = result.assessment
            } else if (job.kind === 'recheck') {
              const q = plan.guide.questions[job.at]!
              if (addSources(q, result.question.sources, day)) clearAssessment(plan, answers)
              else q.research = { day, added: 0, unread: q.research?.unread ?? 0 }
              current.step = 'overview'
              delete current.work
              return
            } else plan.guide.questions.push(result.question)
            current.step = stepAfterWork(plan, answers)
            delete current.work
          },
          job.kind === 'recheck',
        )
      } catch (error) {
        await this.publish(id, (current) => {
          if (current.work)
            current.work.error = `${job.kind === 'frontier' ? 'Frontier could not assess the options' : 'Sky could not complete the check'}. ${said(error)}`
        }).catch(() => {})
      } finally {
        this.running.delete(key)
        release()
      }
    })()
    return session
  }

  private working(session: WizardSession): boolean {
    return !!session.work && !session.work.error
  }

  async dropWork(id: string): Promise<WizardSession> {
    return this.change(id, (session) => {
      if (this.working(session)) throw new FutureError('Sky is still working on this decision.', 409)
      delete session.work
    })
  }

  /** Start the thinking again after it failed or was cut short. */
  async retry(id: string): Promise<WizardSession> {
    const session = await this.change(id, (current) => {
      if (current.status !== 'failed' || this.working(current))
        throw new FutureError('Sky is already thinking this through.', 409)
      Object.assign(current, { status: 'thinking', stage: 'reading', since: epochMillisecondsNow(), error: null })
    })
    this.think(id)
    return session
  }

  /** The person put the decision in their own words: that can change what is being decided, so Sky starts over. */
  async reword(id: string, input: unknown): Promise<WizardSession> {
    const { text } = RewordInput.parse(input)
    const session = await this.change(id, (current) => {
      if (current.status !== 'ready' || this.working(current) || current.adding)
        throw new FutureError('Sky is still thinking this through.', 409)
      if ((current.answers as DecidingAnswers).sealed)
        throw new FutureError(
          'The first instinct is already sealed. Keep this question and edit the options instead.',
          409,
        )
      Object.assign(current, {
        statement: text,
        why: null,
        status: 'thinking',
        stage: 'reading',
        since: epochMillisecondsNow(),
        error: null,
        plan: null,
        answers: {},
        step: null,
        adding: null,
      })
    })
    this.think(id)
    return session
  }

  /** An option or a want the person typed in: Sky works it out against the plan and adds it. */
  async add(id: string, input: unknown): Promise<WizardSession> {
    const { kind, text, call, because } = AddInput.parse(input)
    const asCall = kind === 'option' && call === true
    const session = await this.change(id, (current) => {
      if (current.status !== 'ready' || current.plan?.kind !== 'deciding')
        throw new FutureError('There is no plan to add that to yet.', 409)
      if (this.working(current) || (current.adding && !current.adding.error))
        throw new FutureError('Sky is already working out something you added.', 409)
      // The reason is kept on the addition while Sky works, so a failed think can be tried again without retyping it.
      current.adding = {
        kind,
        text,
        since: epochMillisecondsNow(),
        error: null,
        ...(asCall ? { call: true, because: because ?? '' } : {}),
      }
    })
    const key = `${id}:add`
    this.running.add(key)
    const release = hold('working out an addition to a decision')
    void (async () => {
      try {
        const plan = session.plan as DecidingPlan
        const title = this.titleOf(session)
        const worked =
          kind === 'option'
            ? await this.options.thinking.addOption({
                plan,
                title,
                text,
                related: await readTextFile(this.file(id, 'evidence.md')).catch(() => ''),
              })
            : await this.options.thinking.addWant({ plan, title, text })
        const extended = asCall ? inOwnWords(worked, text) : worked
        await this.publish(id, (current) => {
          const answers = current.answers as DecidingAnswers
          if (extended.guide) {
            clearAssessment(extended, answers)
            if (kind === 'option') extended.guide.format = 'selection'
            extended.rank = []
            extended.close = null
          }
          current.plan = extended
          current.adding = null
          // What the person added is theirs to weigh: it joins what they had ticked.
          if (kind === 'option') {
            const added = extended.options.length - 1
            answers.options = [...(answers.options ?? plan.options.map((_, at) => at)), added]
            if (asCall) {
              // Typed in at the call, so it is the call. Sky is not told the reason: its read of the option stays
              // its own, and what it would do is still held back until the person moves on.
              answers.call = added
              delete answers.final
              answers.because = { ...answers.because, [added]: because ?? '' }
            }
          } else answers.wants = [...(answers.wants ?? []), extended.wants.length - 1]
        })
      } catch (error) {
        await this.publish(id, (current) => {
          if (current.adding) current.adding.error = `Sky could not work that out: ${said(error)}`
        }).catch(() => {})
      } finally {
        this.running.delete(key)
        release()
      }
    })()
    return session
  }

  /** Drop what the person typed in after Sky failed to work it out. */
  async dropAddition(id: string): Promise<WizardSession> {
    return this.change(id, (session) => {
      if (session.adding && !session.adding.error && this.running.has(`${id}:add`))
        throw new FutureError('Sky is still working that out.', 409)
      session.adding = null
    })
  }

  async discard(id: string): Promise<void> {
    await rm(this.file(id), { force: true })
    await rm(this.file(id, 'evidence.md'), { force: true })
  }

  private async ready(id: string): Promise<WizardSession & { plan: DecidingPlan | DecidedPlan }> {
    const session = await this.get(id)
    if (session.status !== 'ready' || !session.plan || this.working(session) || session.adding)
      throw new FutureError('Sky is still thinking this through.', 409)
    return session as WizardSession & { plan: DecidingPlan | DecidedPlan }
  }

  /** References the notebook can still resolve; a goal or decision renamed since the plan was made is dropped. */
  private refs(record: DecisionRecord): string[] {
    const notebook = this.options.notebook()
    if (!notebook) return []
    return record.rel.filter((ref) => {
      const [kind, name] = [ref.slice(0, ref.indexOf('/')), ref.slice(ref.indexOf('/') + 1)]
      return kind === 'goals'
        ? Boolean(notebook.goals.find(name))
        : kind === 'decisions'
          ? Boolean(notebook.decisions.find(name))
          : false
    })
  }

  /** The file of the open decision this run saved earlier, while it is still open. */
  private openFile(session: WizardSession): string | undefined {
    const entry = session.open ? this.options.notebook()?.decisions.find(session.open) : undefined
    return entry && entry.path.includes('/pending/') ? entry.path : undefined
  }

  /** Tell whoever ties a chat to its decision. The decision is saved either way, so a failure is only said. */
  private async filed(id: string, name: string, warnings: string[]): Promise<void> {
    try {
      await this.options.filed?.(id, name)
    } catch (error) {
      warnings.push(`The chat about this decision was not tied to it: ${said(error)}`)
    }
  }

  private async noted(file: string, old?: string): Promise<void> {
    const notebook = this.options.notebook()
    if (!notebook) return
    try {
      // The page reads again at once; the notebook's own reading of the new file can be a moment behind.
      if (old && old !== file) notebook.decisions.delete(old)
      notebook.decisions.set(file, await readTextFile(file))
    } catch {
      // The file watcher brings it in.
    }
  }

  /**
   * Stop before the call is made, to check something first. The decision is
   * already in the notebook as open; this brings it up to date with the day to
   * decide by and adds the checks the person asked for as to-dos. The run
   * stays, and the wizard picks up at the call when the person comes back.
   */
  async saveOpen(id: string): Promise<WizardSaved> {
    const before = await this.ready(id)
    const blocked = actionBlocker(before.plan, before.answers, 'open')
    if (blocked) throw new FutureError(blocked, 409)
    // The open decision is written, or brought up to date with the day to decide by.
    await this.keepFiled(id, true)
    const session = await this.ready(id)
    const plan = session.plan as DecidingPlan
    const answers = session.answers as DecidingAnswers
    const record = decidingRecord(plan, answers, true, session.statement)
    const warnings: string[] = []
    let name = session.open
    if (name && !this.openFile(session)) throw new FutureError(`“${name}” is no longer open. Reload Decisions.`, 409)
    if (!this.openFile(session)) {
      // A run that never left its first step has no file yet.
      const { desiredOutcomes, record: sections } = recordMarkdown(record)
      const created = await this.options.commands.create({
        title: record.title,
        context: record.context,
        desiredOutcomes,
        record: sections || undefined,
        inForce: false,
        target: record.target ?? undefined,
        rel: this.refs(record),
        category: record.category,
        noEditor: true,
      })
      name = created.name
      await this.noted(created.file)
      const text = await readTextFile(created.file).catch(() => null)
      await this.change(
        id,
        (current) => void Object.assign(current, { open: created.name, openText: text, openStep: session.step }),
      )
      await this.filed(id, created.name, warnings)
    } else if (session.openText == null)
      warnings.push(
        'The decision’s file was changed by hand, so Sky left it as it is. The day to decide by is not in it.',
      )
    const today = (await this.options.today()).ymd
    const chosen = chosenOptions(plan, answers)
    const checks = chosen.flatMap((option) => plan.options[option]!.hinges)
    const todos: string[] = []
    for (const at of answers.hinge === 'check' ? (answers.todos ?? []) : []) {
      const todo = checks[at]?.todo
      if (!todo) continue
      try {
        await this.options.commands.addItem({ task: todo, when: today, category: record.category })
        todos.push(todo)
      } catch (error) {
        warnings.push(`“${todo}” was not added to today’s to-dos: ${said(error)}`)
      }
    }
    // The next visit picks up at the call. How the checks came out is the person's to bring back.
    await this.change(id, (current) => {
      ;(current.answers as DecidingAnswers).hinge = 'checked'
      current.step = 'call'
    })
    return { name: name!, title: record.title, open: true, inForce: false, when: null, look: [], todos, warnings }
  }

  /**
   * Save the decision as made. A run that was saved as open settles that open
   * decision; any other run writes a new one. A to-do goes on each day the
   * person chose to look back.
   */
  async save(id: string): Promise<WizardSaved> {
    const session = await this.ready(id)
    const blocked = actionBlocker(session.plan, session.answers, 'save')
    if (blocked) throw new FutureError(blocked, 409)
    const record =
      session.plan.kind === 'decided'
        ? decidedRecord(session.plan, session.answers as DecidedAnswers)
        : decidingRecord(session.plan, session.answers as DecidingAnswers)
    const { desiredOutcomes, record: sections, decision } = recordMarkdown(record)
    const fields = {
      title: record.title,
      context: record.context,
      desiredOutcomes,
      record: sections || undefined,
      decision: decision!,
      inForce: record.inForce,
      ...(record.firstStep ? { firstStep: record.firstStep } : {}),
      rel: this.refs(record),
      category: record.category,
    }
    const open = this.openFile(session)
    if (session.open && !open) throw new FutureError(`“${session.open}” is no longer open. Reload Decisions.`, 409)
    if (open && (session.openText == null || session.openText !== (await readTextFile(open))))
      throw new FutureError(
        `“${record.title}” was edited outside the wizard. Use Mark as decided on its page to keep those edits.`,
        409,
      )
    const today = (await this.options.today()).ymd
    const written = open
      ? await this.options.commands.settle({
          ...fields,
          file: open,
          expected: session.openText!,
          ...(record.when ? { when: record.when } : {}),
        })
      : await this.options.commands.create({
          ...fields,
          when: record.when && record.when !== today ? record.when : undefined,
        })
    await this.noted(written.file, open)

    const warnings: string[] = []
    await this.filed(id, written.name, warnings)
    const look: string[] = []
    for (const day of record.look) {
      try {
        // A to-do, not a reminder: it goes with the decision's category to that category's to-dos and schedule,
        // and it stays on its day once checked. Reminders are one list with no category, and a checked one is gone.
        await this.options.commands.addItem({
          task: `Look back on “${record.title}”: did it go the way you expected?`,
          when: day,
          category: record.category,
        })
        look.push(day)
      } catch (error) {
        warnings.push(`The to-do to look back on ${day} was not added: ${said(error)}`)
      }
    }
    // The run ends here. What was weighed stays with the decision, so its page can still show it.
    const weighed = session.plan.kind === 'deciding' ? this.weighedFile(written.name) : null
    if (weighed) {
      await mkdir(path.dirname(weighed), { recursive: true })
      await writeFile(weighed, JSON.stringify({ plan: session.plan, answers: session.answers })).catch(() => {})
    }
    await this.discard(id)
    return {
      name: written.name,
      title: record.title,
      open: false,
      inForce: record.inForce,
      when: record.when && record.when.slice(0, 10) !== today ? record.when.slice(0, 10) : null,
      look,
      todos: record.firstStep ? [record.firstStep] : [],
      warnings,
    }
  }

  /**
   * Decisions the notebook points to, found once a day. `known` are the titles
   * already written down; a find that has since become a decision or a run is
   * left out.
   */
  async finds(known: string[], again = false): Promise<FindsView> {
    const file = path.join(this.options.dir, 'finds.json')
    const today = (await this.options.today()).ymd
    let state: (FindsView & { day: string }) | null = null
    try {
      state = JSON.parse(await readFile(file, 'utf8'))
    } catch {
      // Nothing found yet.
    }
    const stale = !state || state.day !== today || (state.status === 'looking' && !this.finding)
    if ((stale || again) && !this.finding) {
      this.finding = true
      state = { day: today, status: 'looking', finds: [], error: null }
      await mkdir(this.options.dir, { recursive: true })
      await writeFile(file, JSON.stringify(state))
      const release = hold('looking for decisions in the notebook')
      void (async () => {
        let next: FindsView & { day: string }
        try {
          next = { day: today, status: 'ready', finds: await this.options.thinking.find({ known }), error: null }
        } catch (error) {
          next = {
            day: today,
            status: 'failed',
            finds: [],
            error: `Sky could not look through your notebook: ${said(error)}`,
          }
        }
        await writeFile(file, JSON.stringify(next)).catch(() => {})
        this.finding = false
        release()
      })()
    }
    const taken = [...known, ...(await this.list()).map((run) => run.title)]
    const finds: Find[] = (state?.finds ?? []).filter((find) => !taken.some((title) => same(title, find.title)))
    return { status: state?.status ?? 'looking', finds, error: state?.error ?? null }
  }
}
