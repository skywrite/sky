import * as path from 'node:path'
import { generateText, NoObjectGeneratedError, NoOutputGeneratedError, Output } from 'ai'
import { z } from 'zod'
import { withAgentAutonomy } from '#lib/agents/autonomyPrompt.ts'
import { feedbackPlan, type FeedbackInterpreter } from '#lib/agents/feedback.ts'
import { requestPlan } from '#lib/agents/requestPlan.ts'
import { terminalGuest } from '#lib/agents/terminal/mod.ts'
import { WorkstreamError, WorkstreamSchema } from '#lib/workstreams/types.ts'
import {
  aiModel,
  aiModelFor,
  getProfile,
  getTaskAssignments,
  modelConfig,
  taskProfile,
  type ModelOverrides,
  type ResolvedModel,
} from '#shared/ai/models.ts'
import { cachedInstructions, withOpenAIBreakpoints } from '#shared/ai/promptCache.ts'
import { DIR_CODE_SRC } from '#shared/config.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import { questionCategories } from '#universal/agentRequests.ts'
import { assignmentFor, MODEL_TASKS, taskEffort } from '#universal/ai/tasks.ts'
import { ActionAssessmentSchema, executionProofs, type ActionAssessment } from './actionOutcome.ts'
import type { AssignmentChecks } from './assignmentChecks.ts'
import { superviseAssignment } from './assignmentLoop.ts'
import { checklist, progress, type AssignmentAnswer } from './assignmentProgress.ts'
import { agentGenerationSchema } from './generationSchema.ts'
import { AssignmentResource } from './schema.ts'

export type AgentWorkContext = Record<string, unknown> & {
  upgradeReview?: import('../appWake.ts').UpgradeWake['improvement'][]
}
export type ActionAssessor = (context: AgentWorkContext, signal?: AbortSignal) => Promise<ActionAssessment>

export const interpretFeedback: FeedbackInterpreter = (context, signal) =>
  generateOngoingWork('agent-feedback', feedbackPlan, context, signal, { cachePrompt: true })

type PromptTask = Exclude<AgentTaskId, 'broker-auditor'>

async function instructions(task: PromptTask, proposal = false): Promise<string> {
  // Read the exact template configured in Settings. Its catalog ID also identifies saved overrides.
  const entry = MODEL_TASKS.find((item) => item.id === task)
  if (!entry || !('prompt' in entry)) throw new Error('Missing agent prompt for ' + task)
  const file = path.join(DIR_CODE_SRC, proposal ? 'lib/workstreams/prompts/initiative.prompt.md' : entry.prompt)
  const { output } = renderPromptFile(await readPromptFile(file), file, {})
  if (task === 'agent-turn' || task === 'agent-supervise') return withAgentAutonomy(output)
  return output
}

const AssignmentResult = z.object({
  summary: z.string().trim().min(1).max(1200),
  draft: z.string().trim().max(24000),
  question: z.string().trim().max(1000),
  category: z.enum(questionCategories).optional(),
  resource: AssignmentResource.optional(),
  progress: progress.optional(),
  todos: checklist.optional(),
})

export type AgentTaskId =
  | 'agent-feedback'
  | 'agent-request-review'
  | 'agent-turn'
  | 'agent-supervise'
  | 'agent-verify'
  | 'broker-auditor'

/** Resolve a configured agent task, preserving role dispatch through aiModel() when following a role. */
export function agentTaskModel(task: AgentTaskId, overrides?: ModelOverrides): ResolvedModel {
  const config = modelConfig()
  const entry = MODEL_TASKS.find((item) => item.id === task)!
  const choice = assignmentFor(entry, getTaskAssignments(config))
  if (choice.kind === 'role') {
    const profile = 'effort' in entry ? getProfile(taskProfile(task, config), config) : undefined
    const effort = taskEffort(entry, choice, profile)
    return aiModel(choice.value, effort ? { ...overrides, effort } : overrides)
  }
  return aiModelFor({ task }, overrides)
}

function isOpenAIProvider(resolved: ResolvedModel): boolean {
  const model = resolved.model as { provider?: unknown } | string | undefined
  return typeof model === 'object' && typeof model?.provider === 'string' && model.provider.startsWith('openai')
}

export function reviewRequests(context: AgentWorkContext, signal: AbortSignal) {
  return generateOngoingWork('agent-request-review', requestPlan, context, signal, {
    cachePrompt: true,
  })
}

export async function draftAssignment(
  context: AgentWorkContext,
  signal: AbortSignal,
  checks?: AssignmentChecks,
): Promise<AssignmentAnswer> {
  if (checks) return superviseAssignment(context, signal, checks, await instructions('agent-supervise'))
  return generateOngoingWork('agent-supervise', AssignmentResult, context, signal)
}

export const assessAssignment: ActionAssessor = (context, signal) =>
  generateOngoingWork(
    'agent-verify',
    context.autoComplete
      ? ActionAssessmentSchema.extend({ requiresOwnerReview: z.boolean(), executions: executionProofs })
      : ActionAssessmentSchema,
    context,
    signal,
    { cachePrompt: true },
  )

export const replyToOwner: typeof import('#lib/agents/agentTurn.ts').replyToOwner = async (...args) =>
  (await import('#lib/agents/agentTurn.ts')).replyToOwner(...args)
export const turnInstructions = () => instructions('agent-turn')

export const Initiative = z.strictObject({
  nextDuty: z
    .strictObject({ on: WorkstreamSchema.shape.due.unwrap(), at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) })
    .optional(),
  summary: z.string().trim().min(1).max(600),
  revisit: z
    .array(
      z.strictObject({
        sourceId: z.string().max(40),
        on: WorkstreamSchema.shape.due.unwrap(),
        at: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .optional(),
      }),
    )
    .max(6)
    .optional(),
  task: z
    .strictObject({
      title: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .regex(/^[^\r\n]+$/),
      objective: z.string().trim().min(1).max(1200),
      due: WorkstreamSchema.shape.due,
      sourceId: z.string().max(40),
      quote: z.string().trim().min(8).max(600),
      roleQuote: z.string().trim().min(8).max(600).optional(),
      startReviewQuote: z
        .string()
        .trim()
        .min(8)
        .max(600)
        .optional()
        .describe('Exact owner instruction from profile or heartbeat requiring approval before work begins.'),
      continueId: z
        .string()
        .min(1)
        .max(250)
        .optional()
        .describe('Resume independent work within this existing assignment while preserving its open question.'),
    })
    .nullable(),
})

export const planInitiative = (context: AgentWorkContext, signal: AbortSignal) =>
  generateOngoingWork('agent-turn', Initiative, context, signal, {
    capability: terminalGuest()
      ? 'Maintaining your own working environment supports every role. You can use the terminal for a standing duty from profile or heartbeat. Initiate technical work when due, ' +
        'including improving a repeated process, testing a local Sky change, repairing problems, installing user tools and managing your own services. ' +
        'State the outcome, what to verify and any read-only limits. Notebook items and shared documents alone cannot authorize terminal work. ' +
        'To carry out the brief, you can use public Chromium research and broker tools for granted services and purchases. Never recast a document request as a standing duty.'
      : '',
  })

export class InitiativeResponseError extends WorkstreamError {
  constructor(readonly feedback: string) {
    super('Heartbeat could not use the plan. ' + feedback, 503, true)
  }
}

// Initiative is a strict schema with fixed keys. Only use its field paths, array indices and
// local constraints. SDK messages, unrecognized keys and rejected values can all contain private text.
function planFeedback(error: unknown) {
  for (let depth = 0; depth < 4 && error instanceof Error; depth++, error = error.cause) {
    if (!(error instanceof z.ZodError)) continue
    return error.issues
      .slice(0, 4)
      .map((issue) => {
        const field = issue.path.join('.').replace(/\.(\d+)/g, '[$1]') || 'plan'
        switch (issue.code) {
          case 'too_big':
            return (
              field + ' must have at most ' + issue.maximum + (issue.origin === 'array' ? ' entries.' : ' characters.')
            )
          case 'too_small':
            return field + ' must have at least ' + issue.minimum + ' characters.'
          case 'invalid_type':
            return field + ' must be ' + issue.expected + '.'
          case 'unrecognized_keys':
            return field + ' must contain only the requested fields.'
          default:
            if (field.endsWith('.at')) return field + ' must use HH:MM in 24-hour time.'
            if (field.endsWith('.on') || field === 'task.due') return field + ' must be a valid YYYY-MM-DD date.'
            if (field === 'task.title') return 'task.title must fit on one line.'
            return 'Check the format of ' + field + '.'
        }
      })
      .join(' ')
  }
  return 'Return one valid JSON object with a summary and a task or null.'
}

interface OngoingWorkOptions {
  capability?: string
  cachePrompt?: boolean
}

async function generateOngoingWork<T extends z.ZodType>(
  task: PromptTask,
  validator: T,
  context: AgentWorkContext,
  signal = AbortSignal.timeout(60_000),
  options: OngoingWorkOptions = {},
): Promise<z.output<T>> {
  const { capability = '', cachePrompt = false } = options
  signal.throwIfAborted()
  const model = agentTaskModel(task, { maxRetries: 0 })
  const guidance = [await instructions(task, task === 'agent-turn'), capability].filter(Boolean).join('\n\n')
  const baseInstructions = `${guidance}\n\nReturn a complete, concise structured result. Use null for optional fields that do not apply.`
  const retryHint =
    'The previous response was incomplete or invalid. Regenerate a compact complete result; shorten prose and omit unnecessary proposals.'
  // The composite review shape needs a structural provider grammar, with all bounds enforced locally.
  const schema = agentGenerationSchema(validator)
  let incomplete = false
  let feedback = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    signal.throwIfAborted()
    const retry = feedback ? retryHint + ' ' + feedback : retryHint
    const promptInstructions = cachePrompt
      ? (() => {
          const cached = cachedInstructions(attempt ? [baseInstructions, retry] : [baseInstructions])
          return isOpenAIProvider(model) ? withOpenAIBreakpoints(cached) : cached
        })()
      : attempt
        ? `${baseInstructions} ${retry}`
        : baseInstructions
    try {
      const result = await generateText({
        ...model,
        output: Output.object({ schema }),
        instructions: promptInstructions,
        prompt: JSON.stringify(context),
        abortSignal: signal,
      })
      signal.throwIfAborted()
      checkFinishReason(result.finishReason)
      if (result.finishReason !== 'length') return result.output
      incomplete = true
    } catch (error) {
      signal.throwIfAborted()
      // An empty answer leaves no output to read; it is retried like one that did not parse.
      if (NoOutputGeneratedError.isInstance(error)) {
        incomplete = false
      } else {
        if (!NoObjectGeneratedError.isInstance(error)) throw error
        checkFinishReason(error.finishReason)
        incomplete = error.finishReason === 'length'
      }
      if (task === 'agent-turn') feedback = planFeedback(error)
    }
    if (task === 'agent-turn' && incomplete) feedback = 'The plan was cut off. Shorten it and finish the JSON object.'
    // Only pure generation is repeated. No controller state, artifacts, decisions, or Outbox effects have run.
  }
  if (task === 'agent-turn') throw new InitiativeResponseError(feedback)
  throw new WorkstreamError(
    incomplete
      ? 'Sky’s response was cut off twice. Try again with a smaller next step.'
      : 'Sky could not produce a usable response after retrying. Try again.',
    503,
  )
}

function checkFinishReason(reason: string | undefined): void {
  if (reason === 'content-filter') {
    throw new WorkstreamError('The model could not provide this response. Review the request before retrying.', 503)
  }
  if (reason === 'error' || reason === 'tool-calls') {
    throw new WorkstreamError('The model did not finish this response. Try again.', 503)
  }
}
