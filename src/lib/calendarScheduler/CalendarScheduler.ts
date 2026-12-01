import { z } from 'zod'
import { calendarInstant, calendarNow, instantNow } from '#universal/dates/nbdt/mod.ts'
import { calendarBatch, calendarDraftIdsSchema } from './batch.ts'
import { describePreparation, describeUpdatePreparation } from './describe.ts'
import { CalendarDrafts } from './drafts.ts'
import { CalendarJobs } from './jobs.ts'
import { meetingParticipants } from './organizer.ts'
import { inviteeQuestion } from './people.ts'
import type {
  CalendarApproval,
  CalendarJobBatch,
  CalendarPreparation,
  CalendarPreparedDraft,
  CalendarRequest,
  CalendarSchedulerHost,
} from './types.ts'
import { CalendarUpdates } from './updates.ts'
import type { CalendarUpdateRequest } from './updateTypes.ts'
import { eventFieldsSchema, validateEventUpdate } from './updateValidation.ts'
import { meetingFieldsSchema, meetingInterval, meetingTimingSchema, validateMeeting } from './validation.ts'

const requestSchema = z.object({
  request: z.string().trim().min(1).max(4000),
  account: z.string().trim().min(1).max(254).optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
})

const createSchema = z.object({
  id: z.uuid(),
  fields: z.unknown(),
  reviewKey: z.string().regex(/^[a-f0-9]{64}$/),
})

/** One scheduling workflow for the composer, commands, chat and voice. */
export class CalendarScheduler {
  private readonly drafts: CalendarDrafts
  private readonly jobs: CalendarJobs
  private readonly updates: CalendarUpdates

  constructor(
    private readonly host: CalendarSchedulerHost,
    private readonly options: { hold?: () => () => void; now?: () => string } = {},
  ) {
    this.drafts = new CalendarDrafts(host.dir)
    this.jobs = new CalendarJobs(host, options.hold, options.now)
    this.updates = new CalendarUpdates(host, this.drafts, options.now)
  }

  setup() {
    return this.host.setup()
  }

  people(query: string) {
    return this.host.people(query.slice(0, 200))
  }

  async parse(input: unknown, signal?: AbortSignal) {
    const { query, timezone } = z
      .object({ query: z.string().trim().min(1).max(4000), timezone: z.string().min(1).max(100) })
      .parse(input)
    return this.host.parse(query, timezone, signal)
  }

  async preview(input: unknown) {
    const timing = meetingTimingSchema.parse(input)
    meetingInterval(timing)
    return this.host.availability(timing)
  }

  private requireFuture(fields: Parameters<typeof meetingInterval>[0]): void {
    if (meetingInterval(fields).startMilliseconds <= calendarInstant((this.options.now ?? instantNow)()))
      throw new Error('Choose a future meeting time.')
  }

  async create(input: unknown) {
    const { id, fields: value, reviewKey } = createSchema.parse(input)
    const submitted = validateMeeting(value)
    // Existing IDs retrieve their original outcome, even after the meeting time has passed.
    if (await this.jobs.get(id)) return this.jobs.start(id, submitted, reviewKey)
    this.requireFuture(submitted)
    const setup = await this.host.setup()
    if (!setup.accounts.includes(submitted.account)) throw new Error('Choose a connected Google account.')
    return this.jobs.start(id, validateMeeting(submitted, setup.organizers), reviewKey, undefined, submitted.guests)
  }

  get(id: string) {
    return this.jobs.get(id)
  }

  /** Recovery reads the immutable edited draft; it never interprets the old conversation again. */
  async retryReview(id: string): Promise<CalendarPreparedDraft> {
    const draft = await this.drafts.get(id)
    const job = await this.jobs.get(id)
    if (draft.update || !job?.retryable || job.state !== 'failed')
      throw new Error('Only a failed event that was not saved can be retried. Check its existing result.')
    const setup = await this.host.setup()
    const fields = validateMeeting(draft.fields, setup.organizers)
    if (JSON.stringify(validateMeeting(job.fields, setup.organizers)) !== JSON.stringify(fields))
      throw new Error('The saved calendar result does not match this draft. Check Calendar before continuing.')
    this.requireFuture(fields)
    if (!setup.accounts.includes(fields.account)) throw new Error('Choose a connected Google account.')
    const availability = await this.host.availability(fields)
    return { id, fields, assumptions: draft.assumptions ?? [], availability, reviewKey: availability.reviewKey, job }
  }

  async retry(input: unknown) {
    const { draftId, attemptId, reviewKey } = z
      .object({
        draftId: z.uuid(),
        attemptId: z.uuid(),
        reviewKey: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .parse(input)
    const current = await this.jobs.get(draftId)
    if (current && current.attemptId !== attemptId) return current
    try {
      const reviewed = await this.retryReview(draftId)
      if (reviewed.reviewKey !== reviewKey)
        throw new Error('Calendar availability changed. Review the saved draft again before retrying.')
      return await this.jobs.retry(draftId, attemptId, reviewKey, reviewed.fields)
    } catch (error) {
      // Another tab may have started the same retry during the availability check.
      const latest = await this.jobs.get(draftId)
      if (latest && latest.attemptId !== attemptId) return latest
      throw error
    }
  }

  /** Approval describes persisted fields, never a model-supplied summary or just an ID. */
  async approval(id: string, operation: 'schedule' | 'update'): Promise<CalendarApproval> {
    const draft = await this.drafts.get(id)
    if (Boolean(draft.update) !== (operation === 'update'))
      throw new Error(`Use calendar:${draft.update ? 'update' : 'schedule'} for this draft.`)
    const job = await this.jobs.get(id)
    // Old drafts can include the organizer as a guest. Once created, the receipt records the actual guest list.
    let guestListChanged = false
    if (!draft.update) {
      const fields =
        job?.fields && !job.retryable ? job.fields : validateMeeting(draft.fields, (await this.host.setup()).organizers)
      guestListChanged = fields.guests.length !== draft.fields.guests.length
      draft.fields = fields
    }
    let summary = draft.summary
    if (!summary || guestListChanged) {
      // Drafts prepared before conversational tools existed have no saved presentation.
      const availability = summary ? draft.availability : await this.host.availability(draft.fields, draft.update)
      if (availability && availability.reviewKey !== draft.reviewKey)
        throw new Error('Calendar availability changed. Review the event again before saving.')
      const common = {
        status: 'ready' as const,
        availability,
        assumptions: draft.assumptions ?? [],
        questions: [],
        requestQuestions: [],
        unsupported: [],
      }
      summary = draft.update
        ? describeUpdatePreparation({
            ...common,
            fields: eventFieldsSchema.parse(draft.fields),
            event: draft.update,
            candidates: [],
            addGuests: [],
            removeGuests: [],
            warnings: [],
          })
        : describePreparation({ ...common, fields: draft.fields, invitees: [], accounts: [draft.fields.account] })
    }
    const affectsGuests = [draft.fields, ...(draft.update ? [draft.update.fields] : [])].some((fields) =>
      fields.guests.some((guest) => guest.email.toLowerCase() !== fields.account.toLowerCase()),
    )
    const action = draft.update
      ? 'Save these event changes'
      : draft.fields.recurrence
        ? 'Create this recurring series'
        : 'Create this event'
    const delivery = affectsGuests
      ? draft.update
        ? ' and notify guests.'
        : ' and send invitations.'
      : ' on your calendar.'
    return {
      summary: `${action}${delivery}\n${summary}`,
      needsApproval: affectsGuests && !job,
      ...(!draft.update
        ? {
            draft: {
              id,
              fields: draft.fields,
              assumptions: draft.assumptions ?? [],
              reviewKey: draft.reviewKey,
              availability: draft.availability,
              job: job ?? undefined,
            },
          }
        : {}),
    }
  }

  async prepare(input: CalendarRequest, signal?: AbortSignal): Promise<CalendarPreparation> {
    const request = requestSchema.parse(input)
    const setup = await this.host.setup()
    const timezone = request.timezone ?? setup.timezone
    calendarNow(timezone)
    const parsed = await this.host.parse(request.request, timezone, signal)
    const requestedAccount = request.account?.toLowerCase()
    const accounts = setup.accounts.map((account) => account.toLowerCase())
    const exact = accounts.find((account) => account === requestedAccount)
    const matches = exact
      ? [exact]
      : accounts.filter((account) => !requestedAccount || account.includes(requestedAccount))
    const account = matches.length === 1 ? matches[0]! : ''
    const { invitees, guests } = meetingParticipants(parsed.invitees, account, setup.organizers)
    const fields = {
      ...parsed.fields,
      account,
      guests,
    }
    const questions = [...parsed.questions]
    const requestQuestions = [...parsed.questions]
    const askAboutRequest = (question: string) => {
      questions.push(question)
      requestQuestions.push(question)
    }
    if (!account) {
      questions.push(
        !accounts.length
          ? 'Connect a Google Calendar account in Settings → Connections.'
          : requestedAccount && !matches.length
            ? `No connected account matches "${request.account}". Choose one with --account.`
            : 'Which Google account should organize the meeting? Choose one with --account.',
      )
    }
    for (const invitee of invitees) {
      if (!invitee.selected) questions.push(inviteeQuestion(invitee))
    }
    const checked = meetingFieldsSchema.safeParse(fields)
    if (!checked.success) {
      const labels: Record<string, string> = {
        title: 'Give the meeting a title.',
        date: 'Specify a valid calendar date.',
        time: 'Specify an unambiguous time.',
        timezone: 'Specify a valid timezone.',
        duration: 'Use a duration of 5–720 whole minutes.',
        recurrence: 'Choose a repeat frequency, interval, and valid end date or occurrence count.',
        description: 'Keep the agenda under 8,000 characters.',
        guests: 'Use at most 50 guests with valid email addresses, or leave the guest list empty.',
        conference: 'Choose Zoom or no video conferencing.',
        account: 'Choose a connected Google account.',
      }
      for (const issue of checked.error.issues) {
        const field = String(issue.path[0])
        if ((field === 'account' && !account) || (field === 'guests' && !fields.guests.length)) continue
        const question = labels[field] ?? 'Check the meeting details.'
        if (field === 'account' || field === 'guests') questions.push(question)
        else askAboutRequest(question)
      }
    }
    let availability: CalendarPreparation['availability']
    if (meetingTimingSchema.safeParse(fields).success) {
      try {
        this.requireFuture(fields)
        availability = await this.host.availability(fields)
      } catch (error) {
        askAboutRequest(error instanceof Error ? error.message : 'Could not check the requested time.')
      }
    }
    if (checked.success) {
      try {
        Object.assign(fields, validateMeeting(fields))
      } catch (error) {
        questions.push(error instanceof Error ? error.message : 'Check the meeting details.')
      }
    }
    const status = parsed.unsupported.length ? 'unsupported' : questions.length ? 'needs_input' : 'ready'
    const result: CalendarPreparation = {
      ...parsed,
      invitees,
      organizers: setup.organizers,
      fields,
      questions: [...new Set(questions)],
      requestQuestions: [...new Set(requestQuestions)],
      status,
      accounts,
      availability,
    }
    if (status === 'ready' && availability) {
      result.draftId = await this.drafts.save({
        fields,
        reviewKey: availability.reviewKey,
        summary: describePreparation(result),
        assumptions: result.assumptions,
        availability,
      })
    }
    return result
  }

  /** Persist explicit choices without interpreting the original request again. */
  async review(input: unknown): Promise<CalendarPreparation> {
    const reviewed = z
      .object({
        fields: z.unknown(),
        assumptions: z.array(z.string().max(1000)).max(50).default([]),
        reviewKey: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      })
      .strict()
      .parse(input)
    const setup = await this.host.setup()
    const fields = validateMeeting(reviewed.fields, setup.organizers)
    this.requireFuture(fields)
    if (!setup.accounts.includes(fields.account)) throw new Error('Choose a connected Google account.')
    const availability = await this.host.availability(fields)
    if (reviewed.reviewKey && reviewed.reviewKey !== availability.reviewKey)
      throw new Error('Calendar availability changed. Check your day again before saving these edits.')
    const result: CalendarPreparation = {
      status: 'ready',
      fields,
      accounts: setup.accounts,
      availability,
      invitees: fields.guests.map((guest) => ({ query: guest.name || guest.email, candidates: [], selected: guest })),
      assumptions: reviewed.assumptions,
      questions: [],
      requestQuestions: [],
      unsupported: [],
    }
    result.draftId = await this.drafts.save({
      fields,
      reviewKey: availability.reviewKey,
      summary: describePreparation(result),
      assumptions: result.assumptions,
      availability,
    })
    return result
  }

  async send(id: string) {
    const draft = await this.drafts.get(id)
    if (draft.update) return this.update(id)
    return this.create({ id, ...draft })
  }

  /** Check every draft before starting any writes; each event retains its own durable receipt. */
  async sendBatch(input: unknown): Promise<CalendarJobBatch> {
    const ids = calendarDraftIdsSchema.parse(input)
    const drafts = await Promise.all(ids.map((id) => this.drafts.get(id)))
    const previous = await Promise.all(ids.map((id) => this.jobs.get(id)))
    const setup = await this.host.setup()
    const fields = drafts.map((draft, index) => {
      if (draft.update) throw new Error('Use calendar:update for event update drafts.')
      const fields = validateMeeting(draft.fields, previous[index] ? undefined : setup.organizers)
      if (!previous[index]) {
        this.requireFuture(fields)
        if (!setup.accounts.includes(fields.account)) throw new Error('Choose a connected Google account.')
      }
      return fields
    })
    const jobs: CalendarJobBatch['jobs'] = []
    for (const [index, id] of ids.entries()) {
      try {
        const draft = drafts[index]!
        jobs.push(
          await this.jobs.start(id, fields[index]!, draft.reviewKey, undefined, validateMeeting(draft.fields).guests),
        )
      } catch (error) {
        jobs.push({
          id,
          state: 'uncertain',
          message:
            error instanceof Error
              ? error.message
              : 'Could not confirm this calendar request. Check its status before retrying.',
        })
      }
    }
    return calendarBatch(jobs)
  }

  prepareUpdate(input: CalendarUpdateRequest, signal?: AbortSignal) {
    return this.updates.prepare(input, signal)
  }

  reviewUpdate(input: unknown) {
    return this.updates.review(input)
  }

  async update(id: string) {
    const draft = await this.drafts.get(id)
    if (!draft.update) throw new Error('Prepare an event update with calendar:update first.')
    const previous = await this.jobs.get(id)
    if (previous) return previous
    const setup = await this.host.setup()
    const fields = validateEventUpdate(draft.update, draft.fields, (this.options.now ?? instantNow)(), setup.organizers)
    if (!setup.accounts.includes(fields.account)) throw new Error('Choose a connected Google account.')
    return this.jobs.start(id, fields, draft.reviewKey, draft.update)
  }
}
