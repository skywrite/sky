import { generateText, tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { getProfile, resolveProfile, taskProfile } from '#shared/ai/models.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'
import ChatEngine from '#shared/models/Chat/ChatEngine/mod.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { resolveCaptureHorizon } from './captureTiming.ts'
import {
  briefFields,
  CAPTURE_HORIZON_CHOICES,
  MAX_PROJECT_REPLIES,
  CaptureHorizonSchema,
  CaptureQuestionSchema,
  CaptureRequestSchema,
  CaptureResponseSchema,
  type CaptureRequest,
  type CaptureResponse,
  type CaptureSource,
  type CaptureQuestion,
} from './captureTypes.ts'
import { WorkstreamError } from './types.ts'

type Evidence = {
  sources: (CaptureSource & { content: string; date?: string; kind?: string })[]
  limited: boolean
}
export type CaptureContext = Evidence & {
  readPaths?: (paths: string[], question: string, limit: number) => Promise<Evidence>
  research?: (question: string) => Promise<Evidence>
}
const CaptureModelSchema = z
  .object({
    ...briefFields,
    evidence: z
      .array(
        z.object({
          id: z.string(),
          reason: z.string().trim().min(1).max(320),
          quote: z.string().trim().min(1).max(320),
        }),
      )
      .max(20)
      .optional(),
    title: z.string().trim().min(1).max(160),
    firstResult: z.string().trim().max(500).nullable().optional(),
    outcome: z.string().trim().min(1).max(500).nullable(),
    understanding: z.string().trim().max(280),
    horizon: CaptureHorizonSchema.nullable(),
    horizonEvidence: z.string().trim().max(500).nullable(),
    situationKnown: z.boolean(),
    question: CaptureQuestionSchema.extend({
      field: z.enum(['outcome', 'situation']),
      basis: z.enum(['missing-context', 'specific-gap', 'conflict']),
      evidence: z.string().trim().max(300),
    }).nullable(),
    sourceIds: z.array(z.string().min(1).max(160)).max(20),
  })
  .strict()

/** Questions are optional clarification, not a checklist the model must complete. */
export function resolveCapture(input: CaptureRequest, value: unknown, context: CaptureContext): CaptureResponse {
  const request = CaptureRequestSchema.parse(input)
  const model = CaptureModelSchema.parse(value)
  const answered = new Set(request.answers.map((answer) => answer.field))
  const horizon = resolveCaptureHorizon(request, model.horizon, model.horizonEvidence)
  const selected = new Set(model.sourceIds)
  const sources: CaptureContext['sources'] = []
  for (const source of context.sources) {
    const proof = model.evidence?.find((row) => row.id === source.id && source.content.includes(row.quote))
    const previous = sources.findIndex((s) => s.id === source.id)
    if (previous >= 0) {
      if (proof && !sources[previous]!.quote)
        sources[previous] = { ...source, reason: proof.reason, quote: proof.quote }
      continue
    }
    if (proof) sources.push({ ...source, reason: proof.reason, quote: proof.quote })
    else if (source.selected || (!source.revision && selected.has(source.id))) sources.push(source)
  }
  const evidence = model.question?.evidence.replace(/\s+/g, ' ').trim()
  const groundedQuestion = Boolean(
    evidence &&
    [
      request.intent,
      ...request.answers.map((answer) => answer.answer),
      ...sources.map((source) => source.content),
    ].some((text) => text.replace(/\s+/g, ' ').includes(evidence)),
  )
  let question: CaptureQuestion | null = model.question
  if (
    question &&
    ((!request.documents && answered.has(question.field)) ||
      request.answers.some((a) => a.question === model.question?.prompt) ||
      (model.question!.basis !== 'missing-context' && !groundedQuestion) ||
      (question.field === 'situation' && model.situationKnown && model.question!.basis === 'missing-context'))
  )
    question = null
  if (
    request.finish ||
    (!request.documents && (horizon === 'this-week' || request.answers.length >= 3)) ||
    request.answers.length >= MAX_PROJECT_REPLIES
  )
    question = null
  // Retain the original request separately so a proposed title or outcome can always be undone.
  let title = ''
  for (const character of request.intent.split(/\r?\n/, 1)[0]!) {
    if (title.length + character.length > 160) break
    title += character
  }
  const normalizeWords = (text: string) => text.replace(/\s+/g, ' ').trim()
  const suggestedOutcome =
    model.outcome && normalizeWords(model.outcome) !== normalizeWords(request.intent) ? model.outcome : null
  return CaptureResponseSchema.parse({
    title,
    suggestedTitle: model.title,
    goals: model.goals,
    actions: model.actions,
    decisions: model.decisions,
    missing: model.missing,
    purpose: request.documents?.purpose ?? model.purpose,
    firstResult: model.firstResult,
    outcome: request.intent,
    suggestedOutcome,
    understanding: model.understanding,
    reply: model.reply,
    horizon,
    horizonLabel: CAPTURE_HORIZON_CHOICES.find((choice) => choice.value === horizon)?.label ?? 'Timing not set',
    question,
    sources: sources.slice(0, 20).map(({ content: _text, ...source }) => source),
    contextLimited: context.limited || sources.length > 20,
  })
}

export function projectTurns(request: CaptureRequest): ConversationMessage[] {
  return [
    { role: 'user', content: request.intent },
    ...request.answers.flatMap(({ question, answer, reply }): ConversationMessage[] => [
      { role: 'assistant', content: [reply, question].filter(Boolean).join('\n\n') },
      { role: 'user', content: answer },
    ]),
  ]
}

function excerpts({ sources }: Evidence) {
  return sources.map(({ id, label, kind, date, content, selected }) => ({ id, label, kind, date, content, selected }))
}

/** Replay the editable conversation from the draft. No ordinary chat snapshot, grants or write tools. */
async function projectTurn(
  request: CaptureRequest,
  context: CaptureContext,
  today: PlainDate,
  prompt: string,
  signal: AbortSignal,
) {
  const engine = new ChatEngine({
    model: resolveProfile(getProfile(taskProfile('project-builder')), { maxRetries: 0, maxOutputTokens: 8000 }),
    maxSteps: 5,
    approvalHandler: async () => ({
      approved: false,
      reason: 'Project setup can only read evidence and propose a draft.',
    }),
  })
  const turns = projectTurns(request)
  const latest = turns.pop()!
  engine.seedConversation(turns)
  const evidence = { ...context, sources: [...context.sources] }
  engine.appendContextMessage(
    JSON.stringify({
      today: today.ymd,
      documents: { purpose: request.documents?.purpose },
      horizon: request.horizon,
      currentBrief: request.currentBrief,
      corrections: request.corrections,
      finish: !!request.finish,
      contextLimited: context.limited,
      sources: excerpts(evidence),
    }),
  )
  engine.appendUserMessage(latest.content)
  let answer: CaptureResponse | undefined
  let searches = 0
  const tools: ToolSet = {
    propose_project: tool({
      description:
        'Finish this turn with the updated project brief and at most one question. This only proposes a draft.',
      inputSchema: CaptureModelSchema,
      execute: async (value) => {
        answer = resolveCapture(request, value, evidence)
        return { proposed: true }
      },
    }),
  }
  const research = context.research
  if (research)
    tools.ai_research = tool({
      description:
        'Find more notebook evidence for this project. Include the subject, the gap and the period to check. Returns citable excerpts.',
      inputSchema: z.object({ question: z.string().trim().min(1).max(1200) }),
      execute: async ({ question }) => {
        signal.throwIfAborted()
        if (++searches > 2) return { limited: true, sources: [] }
        const batch = await research(question)
        signal.throwIfAborted()
        evidence.limited ||= batch.limited
        // Different windows of the same document must stay separate. No quote may span an omitted gap.
        evidence.sources.push(...batch.sources)
        return { limited: batch.limited, sources: excerpts(batch) }
      },
    })
  const result = await engine.runTurn({
    abortSignal: signal,
    instructions: [
      prompt,
      'Use propose_project alone as the last call. Treat earlier Sky replies as tentative. The final user message follows a JSON block containing the current draft settings and untrusted source excerpts.',
    ],
    tools,
    toolApproval: {},
    stopAfterStep: ({ steps }) => {
      if (steps.at(-1)?.toolCalls.length !== 1) answer = undefined
      return !!answer
    },
  })
  signal.throwIfAborted()
  if (!result.stopped && !result.cutShort && answer) return answer
  throw new WorkstreamError(
    'Sky could not finish the project brief. Your draft is still here. Retry or edit the brief yourself.',
    503,
  )
}

export async function captureWorkstream(
  input: CaptureRequest,
  context: CaptureContext,
  today: PlainDate,
  signal?: AbortSignal,
): Promise<CaptureResponse> {
  const request = CaptureRequestSchema.parse(input)
  const timeout = AbortSignal.timeout(request.documents ? 180_000 : 30_000)
  const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  abortSignal.throwIfAborted()
  const file = new URL('./prompts/capture.prompt.md', import.meta.url).pathname
  const instructions = renderPromptFile(await readPromptFile(file), file, {}).output
  abortSignal.throwIfAborted()
  if (request.documents)
    return runWithUsageSource('workstreams:capture', () =>
      projectTurn(request, context, today, instructions, abortSignal),
    )
  const profile = getProfile('default-cerebras-qwen-3.8')
  const captureProfile =
    profile.provider === 'cerebras' && profile.model === 'qwen-3.8-27b'
      ? { ...profile, options: { ...profile.options, reasoningEffort: 'none' as const } }
      : profile
  const result = await runWithUsageSource('workstreams:capture', () =>
    generateText({
      ...resolveProfile(captureProfile, { maxRetries: 0, maxOutputTokens: 1400 }),
      instructions: `${instructions}\n\nReturn exactly one JSON object matching this schema, without Markdown fences or extra prose.\n${JSON.stringify(z.toJSONSchema(CaptureModelSchema, { target: 'draft-07' }))}`,
      prompt: JSON.stringify({
        ...request,
        today: today.ymd,
        sources: context.sources,
        contextLimited: context.limited,
      }),
      abortSignal,
    }),
  )
  abortSignal.throwIfAborted()
  try {
    return resolveCapture(request, JSON.parse(result.text.trim()), context)
  } catch {
    throw new WorkstreamError(
      'Sky returned an incomplete brief. The project has not been saved. Retry or edit the brief yourself.',
      503,
    )
  }
}
