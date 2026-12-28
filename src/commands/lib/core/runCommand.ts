import type { Args } from '#commands/lib/commands.d.ts'
import { EventOutput, type OutputEvent } from '../output/EventOutput.ts'
import type {
  ConfirmPrompt,
  FormAnswers,
  FormPrompt,
  MeetingCategoryReview,
  MeetingDraft,
  MeetingReviewAnswer,
  MultiselectAtAnswer,
  MultiselectAtPrompt,
  MultiselectPrompt,
  PlaceAnswer,
  PlacePrompt,
  Prompter,
  PromptRequest,
  SelectPrompt,
  TextPrompt,
} from '../prompt/Prompter.ts'
import type CommandContext from './CommandContext.ts'
import type { CommandResult } from './CommandResult.ts'
import CommandService from './CommandService.ts'

/**
 * A command run as one stream: everything it reports, every question it
 * asks, then its result. This is the one place a generator lives in the
 * framework. Commands themselves stay plain: they call `output.stage()`,
 * `output.tick()`, `output.write()` and `await context.prompt.…`, and this
 * turns those pushes into a pull a host reads with `for await`.
 *
 *   for await (const event of runCommand('meeting:new', { context, args })) …
 *
 * A question arrives as a `prompt` event carrying its own `reply`; the
 * command's await resolves when the host calls it. Stopping the loop early
 * cancels the run: the command's signal fires and every open question is
 * answered null, as is any it asks after, so it winds down at its next check.
 */

export interface PromptEvent {
  type: 'prompt'
  id: string
  request: PromptRequest
  /** Answer the question; a second call is ignored */
  reply: (answer: unknown) => void
}

export type RunEvent = OutputEvent | PromptEvent

export interface RunOptions {
  /** The host's context: config, env, secrets, clock. Its output and prompt are replaced by the runner's. */
  context: CommandContext
  args?: Record<string, unknown>
  /** What the host states outright, as the CLI would have typed it — a stated `when` beats an extracted one */
  rawArgs?: Args
  /** Optional local assessment for the meeting write-up review. */
  meetingCategory?: (draft: MeetingDraft) => Promise<MeetingCategoryReview>
  /** The host's cancel */
  signal?: AbortSignal
}

/** Questions become events with a reply; a cancel answers every open one with null, and every later one at once. */
export class EventPrompter implements Prompter {
  readonly interactive = true
  private readonly pending = new Map<string, (answer: unknown) => void>()
  private counter = 0
  private cancelled = false

  readonly reviewMeeting?: Prompter['reviewMeeting']

  constructor(
    private readonly push: (event: PromptEvent) => void,
    meetingCategory?: RunOptions['meetingCategory'],
  ) {
    if (meetingCategory) {
      this.reviewMeeting = async (prompt, draft) => {
        if (this.cancelled) return null
        const { guess, picked } = await meetingCategory(draft)
        return this.ask<MeetingReviewAnswer>({ kind: 'meeting-review', prompt: { ...prompt, guess, picked } })
      }
    }
  }

  private ask<T>(request: PromptRequest): Promise<T | null> {
    // Asked on the way out of a cancelled run: no one is left to answer, and
    // a wait would hold the run, and the host's restart, open for good.
    if (this.cancelled) return Promise.resolve(null)
    const id = `p${++this.counter}`
    return new Promise<T | null>((resolve) => {
      const reply = (answer: unknown) => {
        if (this.pending.delete(id)) resolve(answer as T | null)
      }
      this.pending.set(id, reply)
      this.push({ type: 'prompt', id, request, reply })
    })
  }

  text(prompt: TextPrompt): Promise<string | null> {
    return this.ask<string>({ kind: 'text', prompt })
  }

  confirm(prompt: ConfirmPrompt): Promise<boolean | null> {
    return this.ask<boolean>({ kind: 'confirm', prompt })
  }

  select(prompt: SelectPrompt): Promise<string | null> {
    return this.ask<string>({ kind: 'select', prompt })
  }

  multiselect(prompt: MultiselectPrompt): Promise<string[] | null> {
    return this.ask<string[]>({ kind: 'multiselect', prompt })
  }

  multiselectAt(prompt: MultiselectAtPrompt): Promise<MultiselectAtAnswer | null> {
    return this.ask<MultiselectAtAnswer>({ kind: 'multiselect-at', prompt })
  }

  place(prompt: PlacePrompt): Promise<PlaceAnswer | null> {
    return this.ask<PlaceAnswer>({ kind: 'place', prompt })
  }

  form(prompt: FormPrompt): Promise<FormAnswers | null> {
    return this.ask<FormAnswers>({ kind: 'form', prompt })
  }

  get waiting(): boolean {
    return this.pending.size > 0
  }

  cancel(): void {
    this.cancelled = true
    // A reply removes its own entry; deleting the visited entry mid-iteration is safe on a Map.
    for (const reply of this.pending.values()) reply(null)
  }
}

export async function* runCommand(name: string, options: RunOptions): AsyncGenerator<RunEvent, CommandResult, void> {
  const queue: RunEvent[] = []
  let wake: (() => void) | null = null
  const push = (event: RunEvent) => {
    queue.push(event)
    wake?.()
    wake = null
  }

  // The run's own signal: fired by the host's, or by the host walking away.
  const controller = new AbortController()
  const onHostAbort = () => controller.abort()
  if (options.signal?.aborted) controller.abort()
  else options.signal?.addEventListener('abort', onHostAbort, { once: true })
  const prompter = new EventPrompter(push, options.meetingCategory)
  controller.signal.addEventListener('abort', () => prompter.cancel(), { once: true })

  const context = options.context.fork({
    output: new EventOutput(push),
    prompt: prompter,
    signal: controller.signal,
  })
  const tasks = new CommandService(context, {}, options.rawArgs)

  let settled = false
  const run = tasks.run(name, options.args)
  const mark = () => {
    settled = true
    wake?.()
    wake = null
  }
  run.then(mark, mark)

  try {
    while (true) {
      while (queue.length > 0) yield queue.shift()!
      if (settled) break
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    }
    while (queue.length > 0) yield queue.shift()!
    return await run
  } finally {
    controller.abort()
    options.signal?.removeEventListener('abort', onHostAbort)
  }
}
