import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { getProfile, resolveProfile, taskProfile, type ResolvedModel } from '#shared/ai/models.ts'
import { runWithUsageSource } from '#shared/ai/usageLog.ts'
import ChatEngine from '#shared/models/Chat/ChatEngine/mod.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import { readPromptFile } from '#shared/prompts/load.ts'
import { renderPromptFile } from '#shared/prompts/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { configureAutomation, proposalFromDraft } from './configure.ts'
import {
  AutomationCapabilityGapSchema,
  AutomationDestinationSchema,
  AutomationSetupQuestionSchema,
  AutomationSetupRequestSchema,
  AutomationSetupResponseSchema,
  AutomationSetupSchema,
  MAX_AUTOMATION_ANSWERS,
  RelatedRoutineSchema,
  type AutomationCapabilityGap,
  type AutomationCommand,
  type AutomationProposal,
  type AutomationSetup,
  type AutomationSetupRequest,
  type AutomationSetupResponse,
  type AvailableConnection,
  type ExistingAutomationSummary,
} from './setupTypes.ts'
import { ALLOWED_AI_TASK_TOOLS } from './sources.ts'
import { validateAutomationCharter, type CommandParamSpec } from './validate.ts'

export interface AutomationSetupContext {
  today: PlainDate
  nowTime?: string
  commands: () => Promise<AutomationCommand[]>
  getCommandParams?: (run: string) => Promise<Record<string, CommandParamSpec> | undefined>
  existingAutomations: () => Promise<ExistingAutomationSummary[]>
  connections?: () => Promise<AvailableConnection[]>
  readCharter?: (name: string) => Promise<string | null>
  model?: ResolvedModel
}

const ModelSetupOutputSchema = z
  .object({
    destination: AutomationDestinationSchema.default('automation'),
    destinationReason: z.string().trim().max(400).optional(),
    understanding: z.string().trim().min(1).max(600),
    reply: z.string().trim().min(1).max(1200),
    setup: AutomationSetupSchema.nullable(),
    gaps: z.array(AutomationCapabilityGapSchema).max(12).default([]),
    relatedNames: z
      .array(z.object({ name: z.string().trim().min(1), overlap: z.string().trim().min(1).max(280) }))
      .max(8)
      .default([]),
    question: AutomationSetupQuestionSchema.nullable().default(null),
  })
  .strict()

export type ModelSetupOutput = z.infer<typeof ModelSetupOutputSchema>

/**
 * Honor explicit owner edits when rebuilding a proposal so a follow-up turn
 * never silently reverts a schedule, time, command list, name, or brief the owner set.
 */
export function applyExplicitEdits(
  proposed: AutomationSetup,
  currentSetup: AutomationSetup | undefined,
  edited: readonly string[],
): AutomationSetup {
  if (!currentSetup || !edited.length) return proposed
  const next: AutomationSetup = { ...proposed }
  const set = new Set(edited)
  if (set.has('commands') && currentSetup.commands.length) next.commands = currentSetup.commands
  if (set.has('name') && currentSetup.name) next.name = currentSetup.name
  if (set.has('brief') && currentSetup.brief !== undefined) next.brief = currentSetup.brief
  if (set.has('tz')) {
    if (currentSetup.tz) next.tz = currentSetup.tz
    else delete next.tz
  }
  if (set.has('until')) {
    if (currentSetup.until) next.until = currentSetup.until
    else delete next.until
  }
  if (set.has('schedule') || set.has('at') || set.has('every')) {
    if (currentSetup.every !== undefined) {
      next.every = currentSetup.every
      delete next.at
      delete next.tz
    } else if (currentSetup.at !== undefined) {
      next.at = currentSetup.at
      delete next.every
    }
  }
  if (currentSetup.revise) next.revise = currentSetup.revise
  if (currentSetup.template && !next.template) next.template = currentSetup.template
  return next
}

function dedupeGaps(gaps: readonly AutomationCapabilityGap[]): AutomationCapabilityGap[] {
  const seen = new Set<string>()
  const result: AutomationCapabilityGap[] = []
  for (const gap of gaps) {
    const key = `${gap.kind}:${gap.command ?? ''}:${gap.connection ?? ''}:${gap.summary}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(gap)
  }
  return result.slice(0, 12)
}

function cleanChoices(choices: readonly { value: string; label: string }[]): { value: string; label: string }[] {
  const seen = new Set<string>()
  const result: { value: string; label: string }[] = []
  for (const choice of choices) {
    const label = choice.label.trim()
    const value = choice.value.trim()
    if (!label || !value) continue
    if (/^(?:other(?:\s*[,.:;—–\-(/…]|\s*$)|something else\b|write my own\b)/i.test(label)) continue
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ value, label })
    if (result.length >= 4) break
  }
  return result
}

/**
 * Validate and normalize one setup turn deterministically against the live command catalog,
 * required arguments, existing routines, and explicit owner edits.
 */
export async function resolveAutomationSetup(
  input: AutomationSetupRequest,
  rawModelOutput: unknown,
  facts: {
    today: PlainDate
    commands: readonly AutomationCommand[]
    existing: readonly ExistingAutomationSummary[]
    currentCharter?: { name: string; contents: string }
    getCommandParams?: (run: string) => Promise<Record<string, CommandParamSpec> | undefined>
  },
): Promise<AutomationSetupResponse> {
  const request = AutomationSetupRequestSchema.parse(input)
  const model = ModelSetupOutputSchema.parse(rawModelOutput)
  const existingNames = new Set(facts.existing.map((row) => row.name))
  const byName = new Map(facts.existing.map((row) => [row.name, row]))

  const related = model.relatedNames
    .map((entry) => {
      const found = byName.get(entry.name)
      if (!found) return null
      return RelatedRoutineSchema.parse({
        name: found.name,
        trigger: found.trigger,
        frame: found.frame,
        state: found.state,
        brief: found.brief.slice(0, 400),
        overlap: entry.overlap,
      })
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  let gaps: AutomationCapabilityGap[] = [...model.gaps]
  let proposal: AutomationProposal | null = null

  if (model.setup) {
    const mergedSetup = applyExplicitEdits(
      {
        ...model.setup,
        ...(request.revise ? { revise: request.revise, name: request.revise } : {}),
        ...(request.currentSetup?.template && !model.setup.template ? { template: request.currentSetup.template } : {}),
      },
      request.currentSetup,
      request.edited,
    )
    try {
      const configured = configureAutomation(mergedSetup, {
        commands: facts.commands,
        existingNames,
        today: facts.today,
        current: facts.currentCharter,
      })
      const checked = await validateAutomationCharter(configured.name, configured.contents, {
        commands: facts.commands,
        existingNames,
        revising: Boolean(request.revise),
        getCommandParams: facts.getCommandParams,
        setupOnlySources: request.sources.setupOnly,
      })
      if (checked.ok) {
        proposal = proposalFromDraft(configured)
      } else {
        gaps = [...gaps, ...checked.gaps]
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      const missingCommand = /is not in the catalog/i.test(detail)
      const unsupportedSchedule = /trigger|at:|every:|tz:|until:/i.test(detail)
      gaps.push({
        kind: missingCommand ? 'missing-command' : unsupportedSchedule ? 'unsupported-schedule' : 'missing-argument',
        summary: missingCommand
          ? 'Requested command is not installed'
          : unsupportedSchedule
            ? 'Schedule is not supported'
            : 'Proposal needs valid settings',
        detail,
      })
    }
  }

  gaps = dedupeGaps(gaps)

  let question = model.question
    ? {
        ...model.question,
        choices: cleanChoices(model.question.choices),
      }
    : null

  if (
    question &&
    (request.finish ||
      request.answers.length >= MAX_AUTOMATION_ANSWERS ||
      request.answers.some((item) => item.question.toLowerCase() === question!.prompt.toLowerCase()))
  ) {
    question = null
  }

  // When a valid proposal is complete and has no gaps or open questions, skip asking anything else.
  const ready = Boolean(proposal && gaps.length === 0 && question === null && model.destination === 'automation')

  return AutomationSetupResponseSchema.parse({
    destination: model.destination,
    ...(model.destination !== 'automation' && model.destinationReason
      ? { destinationReason: model.destinationReason }
      : {}),
    understanding: model.understanding,
    reply: model.reply,
    proposal,
    gaps,
    related,
    question,
    ready,
  })
}

export function automationSetupTurns(request: AutomationSetupRequest): ConversationMessage[] {
  return [
    { role: 'user', content: request.request },
    ...request.answers.flatMap(({ question, answer, reply }): ConversationMessage[] => [
      { role: 'assistant', content: [reply, question].filter(Boolean).join('\n\n') },
      { role: 'user', content: answer },
    ]),
  ]
}

const PROMPT_FILE = new URL('./prompts/setup.prompt.md', import.meta.url).pathname

/**
 * Client-independent conversational setup engine for automations.
 * Both a person (via HTTP/CLI) and an authorized agent can invoke this service
 * with the same validation and read-only inspection guarantees.
 */
export async function runAutomationSetup(
  input: AutomationSetupRequest,
  context: AutomationSetupContext,
  signal?: AbortSignal,
): Promise<AutomationSetupResponse> {
  const request = AutomationSetupRequestSchema.parse(input)
  const timeout = AbortSignal.timeout(90_000)
  const abortSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  abortSignal.throwIfAborted()

  const [commands, existing, connections, currentText, promptFile] = await Promise.all([
    context.commands(),
    context.existingAutomations(),
    context.connections ? context.connections() : Promise.resolve([]),
    request.revise && context.readCharter ? context.readCharter(request.revise) : Promise.resolve(null),
    readPromptFile(PROMPT_FILE),
  ])
  abortSignal.throwIfAborted()

  if (request.revise && currentText === null) {
    throw new Error(`No automation named "${request.revise}" exists to revise.`)
  }

  const currentCharter =
    request.revise && currentText !== null ? { name: request.revise, contents: currentText } : undefined
  const instructions = renderPromptFile(promptFile, PROMPT_FILE, {}).output

  const model =
    context.model ??
    resolveProfile(getProfile(taskProfile('automation-setup')), { maxRetries: 0, maxOutputTokens: 8000 })

  return runWithUsageSource('automations:setup', async () => {
    const engine = new ChatEngine({
      model,
      maxSteps: 6,
      approvalHandler: async () => ({
        approved: false,
        reason: 'Automation setup can only inspect commands, connections, and existing routines.',
      }),
    })

    const turns = automationSetupTurns(request)
    const latest = turns.pop()!
    engine.seedConversation(turns)
    engine.appendContextMessage(
      JSON.stringify({
        today: context.today.ymd,
        nowTime: context.nowTime ?? '',
        revise: request.revise,
        currentCharter: currentCharter?.contents,
        currentSetup: request.currentSetup,
        edited: request.edited,
        corrections: request.corrections,
        sources: request.sources,
        finish: Boolean(request.finish),
        installedCommandCount: commands.length,
        existingRoutineCount: existing.length,
        availableConnections: connections,
        aiTaskTools: ALLOWED_AI_TASK_TOOLS,
      }),
    )
    engine.appendUserMessage(latest.content)

    let finalized: AutomationSetupResponse | undefined
    const tools: ToolSet = {
      list_commands: tool({
        description: 'Search installed Sky commands, descriptions, and flags. Pass an empty string to browse all.',
        inputSchema: z.object({ query: z.string().max(120) }),
        execute: async ({ query }) => {
          const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
          const matches = words.length
            ? commands.filter((cmd) =>
                words.every((word) => `${cmd.name} ${cmd.description}`.toLowerCase().includes(word)),
              )
            : commands
          return matches.slice(0, 60).map((cmd) => ({
            name: cmd.name,
            description: cmd.description,
            flags: cmd.flags.map((flag) => ({
              name: flag.name,
              type: flag.type,
              kind: flag.kind,
              description: flag.description,
            })),
          }))
        },
      }),
      list_existing_automations: tool({
        description: 'Inspect existing automations to check for overlap or naming collisions.',
        inputSchema: z.object({}),
        execute: async () =>
          existing.map((row) => ({
            name: row.name,
            run: row.run,
            commands: row.commands,
            trigger: row.trigger,
            frame: row.frame,
            state: row.state,
            brief: row.brief.slice(0, 300),
          })),
      }),
      list_connections: tool({
        description: 'Check which external connections or integrations are available.',
        inputSchema: z.object({}),
        execute: async () => connections,
      }),
      propose_automation: tool({
        description:
          'Finish this turn with your structured understanding, validated setup (or null if blocked), capability gaps, related routines, and at most one question.',
        inputSchema: ModelSetupOutputSchema,
        execute: async (value) => {
          const response = await resolveAutomationSetup(request, value, {
            today: context.today,
            commands,
            existing,
            currentCharter,
            getCommandParams: context.getCommandParams,
          })
          // If the model supplied a setup that failed validation without declaring a gap, give it feedback so it can fix or report cleanly.
          if (value.setup && !response.proposal && value.gaps.length === 0) {
            return {
              accepted: false,
              validationErrors: response.gaps.map((gap) => gap.detail),
              hint: 'Fix the setup using exact command names and required arguments, or set setup to null and explain the gap in gaps.',
            }
          }
          finalized = response
          return { accepted: true, ready: response.ready }
        },
      }),
    }

    const result = await engine.runTurn({
      abortSignal,
      instructions: [
        instructions,
        'Call propose_automation alone as the final step. Never invent commands or substitute an unrelated command when a capability is missing.',
      ],
      tools,
      toolApproval: {},
      stopAfterStep: ({ steps }) => {
        if (steps.at(-1)?.toolCalls.length !== 1) finalized = undefined
        return Boolean(finalized)
      },
    })
    abortSignal.throwIfAborted()
    if (!result.stopped && !result.cutShort && finalized) return finalized
    throw new Error(
      'Sky could not finish preparing this automation. Your request is still here — retry or configure commands manually.',
    )
  })
}
