import type { AnthropicProviderOptions } from '@ai-sdk/anthropic'
import type { CerebrasLanguageModelChatOptions } from '@ai-sdk/cerebras'
import type { GoogleLanguageModelOptions } from '@ai-sdk/google'
import { createOpenAI, type OpenAILanguageModelChatOptions, type OpenAIResponsesProviderOptions } from '@ai-sdk/openai'
import type { XaiResponsesProviderOptions } from '@ai-sdk/xai'
import { type JSONValue, type LanguageModel, wrapLanguageModel } from 'ai'
import { createOllama } from 'ollama-ai-provider-v2'
import { anthropic } from '#shared/ai/llm/anthropicProvider.ts'
import { cerebras, INKLING_2_SMALL_MODEL } from '#shared/ai/llm/cerebrasProvider.ts'
import { gemini } from '#shared/ai/llm/geminiProvider.ts'
import { createModelFetch } from '#shared/ai/llm/modelFetch.ts'
import { openai } from '#shared/ai/llm/openaiProvider.ts'
import { openrouter } from '#shared/ai/llm/openrouterProvider.ts'
import { singleSystemMessageMiddleware } from '#shared/ai/llm/singleSystemMessage.ts'
import { subq } from '#shared/ai/llm/subqProvider.ts'
import { xai } from '#shared/ai/llm/xaiProvider.ts'
import { settingStaleReasoningAside, staleReasoningRetry } from '#shared/ai/staleReasoning.ts'
import { tokenRatioMeter } from '#shared/ai/tokenRatio.ts'
import { usageMeter } from '#shared/ai/usageLog.ts'
import { wellFormedPromptMiddleware } from '#shared/ai/wellFormedPrompt.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import type { SkyConfig } from '#shared/config/types.ts'
import { installTimingTelemetry } from '#shared/timing/sdk.ts'
import {
  effortLevels,
  isEffort,
  optionsWithEffort,
  requiresGeminiReasoning,
  requiresOpenAIReasoning,
  requiresSubQReasoning,
  validateEffort,
  type EffortOverride,
} from '#universal/ai/effort.ts'
import {
  assignmentFor,
  MODEL_TASKS,
  OPUS_PROFILE,
  taskEffort,
  type TaskAssignment,
  type TaskAssignments,
  type TaskId,
} from '#universal/ai/tasks.ts'
import {
  isDefaultToolAssignment,
  MODEL_TOOLS,
  toolAssignmentFor,
  toolEffort,
  type ModelToolId,
  type ToolAssignments,
} from '#universal/ai/toolAssignments.ts'
import { currentProfileName, currentProfiles, PROFILES } from './defaultProfiles.ts'

/**
 * Central registry for AI model selection.
 *
 * Three tiers:
 *   call site -> role      `aiModel('reasoning')`      semantic, stable, model-agnostic
 *   role      -> profile   `reasoning: 'opus-5.6'`     the swap point
 *   profile   -> provider + model + options            the tuned, comparable unit
 *
 * `provider` + `model` are the uniform identity;
 * `options` is the only model-specific part. It holds generic AI-SDK call settings
 * (temperature, maxOutputTokens, ...) AND the provider's own options (effort/thinking
 * for anthropic). The resolver demuxes them into a call: generic -> top level,
 * provider-specific -> `providerOptions[provider]`. Sampling params live in `options`
 * (not top level) on purpose: their validity is model-specific — thinking models 400
 * on `temperature` — so they're set only on profiles whose model accepts them. Per-call
 * needs pass through `overrides` (`aiModel('fast', { temperature: 0 })`), which the
 * resolver drops when the profile's model rejects them.
 *
 * Transcription is a different
 * modality (TranscriptionModel, not LanguageModel) and gets its own resolver later,
 * so it is intentionally absent from the roles below.
 */

export type Provider =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'ollama'
  | 'lm-studio'
  | 'cerebras'
  | 'openrouter'
  | 'subq'
  | 'xai'

/** Provider-agnostic AI-SDK call settings. */
export interface CommonOptions {
  temperature?: number
  maxOutputTokens?: number
  topP?: number
  topK?: number
  maxRetries?: number
}

export interface ModelOverrides extends CommonOptions {
  /** default clears the per-call override and inherits the named preset's effort. */
  effort?: EffortOverride
}

/** Provider-specific option bags. */
interface ProviderOptionsByProvider {
  anthropic: AnthropicProviderOptions
  openai: OpenAIResponsesProviderOptions
  gemini: GoogleLanguageModelOptions
  ollama: Record<string, JSONValue>
  'lm-studio': Record<string, JSONValue>
  cerebras: CerebrasLanguageModelChatOptions | OpenAILanguageModelChatOptions
  openrouter: OpenAILanguageModelChatOptions
  subq: OpenAILanguageModelChatOptions
  xai: XaiResponsesProviderOptions
}

/** A named model configuration: identity (`provider` + `model`) plus a per-model `options` bag. */
export interface ModelProfile<P extends Provider = Provider> {
  provider: P
  model: string
  baseUrl?: string
  /**
   * Tokens the host serves in one request, when that is less than a chat may
   * ask to read. A chat's reading budget is fitted to it — see
   * universal/ai/readingBudget.ts. Absent, the model takes any budget.
   */
  contextWindow?: number
  /** What pickers and Settings call this profile; absent, they show the model's name. */
  label?: string
  options?: CommonOptions & ProviderOptionsByProvider[P]
}

/** Resolver output — spread directly into generateText / streamText. */
export interface ResolvedModel {
  model: LanguageModel
  /** Total request capacity, carried to chat's per-request guard. */
  contextWindow?: number
  temperature?: number
  maxOutputTokens?: number
  topP?: number
  topK?: number
  maxRetries?: number
  providerOptions?: Record<string, Record<string, JSONValue>>
}

export type Role = 'chat' | 'frontier' | 'reasoning' | 'fast' | 'balanced' | 'vision'

/** Identity builder — infers the provider literal so `options` is checked per-provider. */
export function defineProfile<P extends Provider>(profile: ModelProfile<P>): ModelProfile<P> {
  return profile
}

/** Built-in model profiles live in ./defaultProfiles.ts; re-exported here as part of the registry's public surface. */
export { currentProfileName, currentProfiles, PROFILES }
export { ASTRA_PROFILE, RETIRED_PROFILES } from './defaultProfiles.ts'

export type ProfileName = keyof typeof PROFILES

/**
 * Role -> profile pointers. The swap point: repoint a role to move every call site that uses it.
 *
 * `chat` is the profile a new chat opens on, and only that. Chat is its own lane because a long,
 * tool-driven conversation earns Sol's Ultrafast tier, while the one-shot work on `reasoning`
 * (daily summaries, meetings, extraction, document summaries) keeps Opus's depth without that tier's 6x price.
 * `frontier` defaults to GPT-6.3 Astra at xhigh effort for weekly summaries, weekly grading
 * and the final assessment in Decisions. Individual calls can override effort.
 * Chat summaries read `reasoning` too; a thread's picker overrides `chat` for that thread alone.
 */
export const ROLES = {
  chat: 'default-gpt-6.1-sol-ultrafast',
  frontier: 'default-gpt-6.3-astra-xhigh',
  reasoning: 'default-opus-5.6',
  fast: 'default-haiku-5.5',
  balanced: 'default-sonnet-5.6',
  vision: 'default-sonnet-5.6',
} satisfies Record<Role, ProfileName>

const agentPreset = 'default-gemini-4-neon'

/** An agent owns its language roles independently of the Sky that created it. */
export function defaultRoles(agent?: SkyConfig['agent']): Record<Role, ProfileName> {
  if (!agentIdentity(agent)) return ROLES
  return {
    chat: agentPreset,
    frontier: agentPreset,
    reasoning: agentPreset,
    fast: agentPreset,
    balanced: agentPreset,
    vision: agentPreset,
  }
}

type ModelConfig = Partial<SkyConfig['ai']>

// Resolve at read time so an existing agent follows shipped defaults after an
// update. Seeding the file would turn those defaults into permanent overrides.
export function modelConfig(): ModelConfig | undefined {
  const saved = readSkyConfigFile()?.parsed
  if (!saved?.agent) return saved?.ai
  return { ...saved.ai, roles: { ...defaultRoles(saved.agent), ...saved.ai?.roles } }
}

const COMMON_KEYS = new Set<string>(['temperature', 'maxOutputTokens', 'topP', 'topK', 'maxRetries'])

/**
 * Where a provider's model reads its options. The OpenAI chat model reads
 * `providerOptions.openai` whatever the provider is named, so an
 * OpenAI-compatible host files its options under that key.
 */
const PROVIDER_OPTIONS_KEY: Record<Provider, string> = {
  anthropic: 'anthropic',
  openai: 'openai',
  gemini: 'google',
  ollama: 'ollama',
  'lm-studio': 'lm-studio',
  cerebras: 'openai',
  openrouter: 'openai',
  subq: 'openai',
  xai: 'xai',
}

// Ollama and LM Studio belong to this installation, even in a guest with access to shared cloud models.
const modelFetch = createModelFetch({ local: true })
const ollama = createOllama({ fetch: modelFetch })
let _lmStudioProvider: { baseUrl: string; provider: ReturnType<typeof createOpenAI> } | null = null

function getLmStudioProvider(): ReturnType<typeof createOpenAI> {
  return getLmStudioProviderWith('http://localhost:1234/v1')
}

function getLmStudioProviderWith(baseUrl: string): ReturnType<typeof createOpenAI> {
  if (!_lmStudioProvider || _lmStudioProvider.baseUrl !== baseUrl) {
    _lmStudioProvider = {
      baseUrl,
      provider: createOpenAI({ name: 'lm-studio', baseURL: baseUrl, apiKey: 'lm-studio', fetch: modelFetch }),
    }
  }
  return _lmStudioProvider.provider
}

/**
 * Every model the registry hands out is wrapped, so no call site can send a
 * prompt carrying half an emoji — one unpaired surrogate makes the provider
 * reject the entire request body. See wellFormedPromptMiddleware.
 */
function languageModelFor(profile: ModelProfile): LanguageModel {
  return wrapLanguageModel({ model: providerModelFor(profile), middleware: wellFormedPromptMiddleware })
}

function providerModelFor(profile: ModelProfile) {
  switch (profile.provider) {
    case 'openai':
      return openai(profile.model)
    case 'gemini':
      return gemini(profile.contextWindow)(profile.model)
    case 'ollama':
      return ollama(profile.model)
    case 'lm-studio':
      return getLmStudioProviderWith(profile.baseUrl ?? process.env.LM_STUDIO_BASE_URL ?? 'http://localhost:1234/v1')(
        profile.model,
      )
    case 'cerebras':
      // Cerebras takes exactly one system message, first; the cache helpers
      // split instructions into several. Fold them before the request is built.
      return wrapLanguageModel({ model: cerebras().chat(profile.model), middleware: singleSystemMessageMiddleware })
    case 'openrouter':
      return openrouter.chat(profile.model)
    case 'subq':
      // SubQ Chat Completions supports prompt caching, inline images/PDFs, and stateless history.
      return subq().chat(profile.model)
    case 'xai':
      return xai()(profile.model)
    case 'anthropic':
    default:
      return anthropic(profile.model)
  }
}

/** Sampling params thinking models reject; see resolveProfile. */
const SAMPLING_KEYS = ['temperature', 'topP', 'topK'] as const

/** True when a profile turns on extended thinking. */
function thinkingEnabled(profile: ModelProfile): boolean {
  // These models reason by default even when a custom preset omits thinking, and reject
  // sampling params even when a preset turns thinking off (Haiku 5.5's fast profile does).
  if (requiresOpenAIReasoning(profile) || requiresGeminiReasoning(profile) || requiresSubQReasoning(profile))
    return true
  if (
    profile.provider === 'anthropic' &&
    /^claude-(?:opus-5(?:-[56])?|sonnet-5(?:-[56])?|fable-5(?:-[12])?|haiku-5-5)(?:$|-\d{8}$)/.test(profile.model)
  )
    return true
  const thinking = (profile.options as { thinking?: { type?: string } } | undefined)?.thinking
  if (thinking !== undefined && thinking.type !== 'disabled') return true
  const thinkingConfig = (
    profile.options as { thinkingConfig?: { thinkingLevel?: string; thinkingBudget?: number } } | undefined
  )?.thinkingConfig
  return (
    thinkingConfig !== undefined &&
    (thinkingConfig.thinkingLevel !== undefined || (thinkingConfig.thinkingBudget ?? 0) > 0)
  )
}

/**
 * Resolve a profile into spread-ready call args, demuxing generic vs provider-specific
 * options. Per-call `overrides` merge over the profile's common options — but sampling
 * params are dropped when the profile enables thinking (those models reject them), so
 * call sites can ask for determinism without tracking which model a profile resolves to.
 */
export function resolveProfile(profile: ModelProfile, overrides?: ModelOverrides): ResolvedModel {
  if (overrides?.effort !== undefined) {
    validateEffort(profile, overrides.effort)
    if (overrides.effort !== 'default')
      profile = { ...profile, options: optionsWithEffort(profile, overrides.effort) } as ModelProfile
  }
  installTimingTelemetry()
  // Every call the model makes lands in the usage log, whoever made it.
  const base = languageModelFor(profile)
  const resolved: ResolvedModel = {
    model:
      typeof base === 'string'
        ? base
        : wrapLanguageModel({
            model: base,
            middleware: [
              tokenRatioMeter(profile),
              usageMeter(profile),
              // Closest to the provider: a turn Claude refuses for changed history is sent once more.
              ...(profile.provider === 'anthropic' ? [staleReasoningRetry()] : []),
            ],
          }),
    ...(profile.contextWindow === undefined ? {} : { contextWindow: profile.contextWindow }),
  }
  const common = resolved as unknown as Record<string, unknown>
  const providerOptions: Record<string, JSONValue> = {}

  for (const [key, value] of Object.entries(profile.options ?? {})) {
    if (value === undefined) continue
    if (COMMON_KEYS.has(key)) {
      common[key] = value
    } else {
      providerOptions[key] = value as JSONValue
    }
  }

  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (value === undefined || !COMMON_KEYS.has(key)) continue
    common[key] = value
  }

  if (thinkingEnabled(profile)) {
    for (const key of SAMPLING_KEYS) {
      delete common[key]
    }
  }

  if (refusesChangedHistory(profile)) {
    providerOptions['thinking'] = settingStaleReasoningAside(providerOptions['thinking'])
  }

  if (Object.keys(providerOptions).length > 0) {
    const optionsKey =
      profile.provider === 'cerebras' && profile.model === INKLING_2_SMALL_MODEL
        ? 'cerebras'
        : PROVIDER_OPTIONS_KEY[profile.provider]
    resolved.providerOptions = { [optionsKey]: providerOptions }
  }

  return resolved
}

/**
 * Fable 5.2 and Mythos 5.2 tie a reply's reasoning to everything sent before it: the system
 * prompt, the tool list and the earlier messages. When that reasoning comes back after any of
 * those changed, they answer 400 on every account, and a retry sends the same thing again.
 * So they are asked up front to set that reasoning aside. Opus 5.6 and Sonnet 5.6 refuse on
 * every account too, and the AI SDK already asks them. The other Claude models refuse only on
 * newer accounts and are asked after a refusal (staleReasoning.ts).
 */
function refusesChangedHistory(profile: ModelProfile): boolean {
  return profile.provider === 'anthropic' && /^claude-(?:fable|mythos)-5-2(?:$|-\d{8}$)/.test(profile.model)
}

/** Resolve a semantic role (e.g. `aiModel('reasoning')`) to a configured model. */
export function aiModel(role: Role, overrides?: ModelOverrides): ResolvedModel {
  const config = modelConfig()
  return resolveProfile(getProfile(roleProfile(role, config), config), overrides)
}

/**
 * The model id a role currently resolves to, in canonical API form
 * (e.g. "claude-opus-5-6") — for call sites that record the model identity
 * in their output (summary headings, logs, provenance notes). Mirrors
 * aiModel's resolution: configured role -> effective preset.
 */
export function aiModelId(role: Role): string {
  const config = modelConfig()
  return getProfile(roleProfile(role, config), config).model
}

/**
 * AI-SDK entry points re-exported for consumers outside src's resolution
 * scope (the VS Code extension: its own node_modules walk cannot reach
 * src/node_modules, and importing 'ai' from extension source would load a
 * second copy of the SDK). Importing through the registry guarantees the
 * one instance that also built the model objects.
 */
export { generateText, streamText } from 'ai'

/** Every provider the registry can build, as a list — the settings page offers these. */
export const KNOWN_PROVIDERS: readonly Provider[] = [
  'anthropic',
  'openai',
  'gemini',
  'ollama',
  'lm-studio',
  'cerebras',
  'openrouter',
  'subq',
  'xai',
]

const PROVIDERS = new Set<string>(KNOWN_PROVIDERS)

/** User-defined profiles from ~/.sky/config.jsonc (ai.profiles), validated and converted. */
function configProfiles(config: ModelConfig | undefined): Record<string, ModelProfile> {
  const out: Record<string, ModelProfile> = {}
  for (const [name, def] of Object.entries(currentProfiles(config?.profiles))) {
    if (!def || typeof def.model !== 'string' || !PROVIDERS.has(def.provider)) {
      console.warn(`Skipping invalid AI profile "${name}" in ~/.sky/config.jsonc (needs a known provider + a model)`)
      continue
    }
    const builtin = (PROFILES as Record<string, ModelProfile>)[name]
    const sameModel =
      builtin?.provider === def.provider && builtin.model === def.model && builtin.baseUrl === def.baseUrl
    out[name] = {
      provider: def.provider,
      model: def.model,
      baseUrl: def.baseUrl,
      contextWindow: def.contextWindow ?? (sameModel ? builtin.contextWindow : undefined),
      // A preset customized in Settings keeps the built-in's name in the pickers.
      label: sameModel ? builtin.label : undefined,
      options: def.options,
    } as ModelProfile
  }
  return out
}

/** Read fresh so Settings and commands agree without restarting the service. */
export function getRoles(config = modelConfig()): Record<Role, string> {
  return Object.fromEntries(
    Object.entries(ROLES).map(([role, fallback]) => [
      role,
      currentProfileName(config?.roles?.[role as Role] ?? fallback, currentProfiles(config?.profiles)),
    ]),
  ) as Record<Role, string>
}

export function roleProfile(role: Role, config = modelConfig()): string {
  return getRoles(config)[role]
}

/** A chat preference must never change a shared preset or prevent a chat opening after a preset edit. */
export function newChatEffort(name?: string, config = modelConfig()) {
  const effort = config?.chatEffort
  if (!isEffort(effort)) return undefined
  const chat = roleProfile('chat', config)
  if (name !== undefined && name !== chat) return undefined
  const profile = getAllProfiles(config)[chat]
  return profile && effortLevels(profile).includes(effort) ? effort : undefined
}

/** Resolve saved pins for both Settings and commands without rewriting the user's config. */
export function getTaskAssignments(config: ModelConfig | undefined): TaskAssignments {
  // A saved conversation model wins when an older installation had different pins for the same agent.
  const {
    'agent-chat': chat,
    'agent-heartbeat': heartbeat,
    ...assignments
  } = (config?.taskAssignments ?? {}) as TaskAssignments &
    Partial<Record<'agent-chat' | 'agent-heartbeat', TaskAssignment>>
  const previous = chat ?? heartbeat
  if (previous) assignments['agent-turn'] ??= previous
  for (const { id } of MODEL_TASKS) {
    const choice = assignments[id]
    if (choice?.kind === 'preset') {
      assignments[id] = { kind: 'preset', value: currentProfileName(choice.value, currentProfiles(config?.profiles)) }
    }
  }
  return assignments
}

/** Resolve at run time, so a task following a role also follows later edits to that role. */
export function taskProfile(id: TaskId, config = modelConfig()): string {
  const choice = assignmentFor(
    MODEL_TASKS.find((task) => task.id === id)!,
    getTaskAssignments(config),
  )
  return choice.kind === 'preset' ? choice.value : roleProfile(choice.value, config)
}

/** Resolve the same preset and task-specific effort shown in Settings for this call. */
export function aiModelForTask(id: TaskId, config = modelConfig()): ResolvedModel {
  const task = MODEL_TASKS.find((entry) => entry.id === id)!
  const profile = getProfile(taskProfile(id, config), config)
  return resolveProfile(profile, { effort: taskEffort(task, assignmentFor(task, config?.taskAssignments), profile) })
}

export function getToolAssignments(config: ModelConfig | undefined): ToolAssignments {
  const assignments: ToolAssignments = {}
  for (const tool of MODEL_TOOLS) {
    const choice = toolAssignmentFor(tool, config?.toolAssignments)
    if (isDefaultToolAssignment(tool, choice)) continue
    assignments[tool.id] =
      choice.kind === 'preset'
        ? { ...choice, value: currentProfileName(choice.value, currentProfiles(config?.profiles)) }
        : choice
  }
  return assignments
}

/** Inherit the actual caller, including its effort and any chat-specific model definition. */
export function toolModel(id: ModelToolId, parent: ResolvedModel, config = modelConfig()): ResolvedModel {
  const tool = MODEL_TOOLS.find((entry) => entry.id === id)!
  const choice = toolAssignmentFor(tool, getToolAssignments(config))
  if (choice.kind === 'parent') return parent
  const name = choice.kind === 'role' ? roleProfile(choice.value, config) : choice.value
  const profiles = getAllProfiles(config)
  if (!Object.hasOwn(profiles, name))
    throw new Error(
      `${tool.label} cannot use the missing preset “${name}”. Choose a model in Settings → AI → Models → By Tool.`,
    )
  const profile = profiles[name]!
  const effort = choice.kind === 'preset' ? toolEffort(profile, choice.effort) : undefined
  return resolveProfile(profile, { effort })
}

/** All profiles: the built-in defaults plus user profiles from config (config wins on a name clash). */
export function getAllProfiles(config = modelConfig()): Record<string, ModelProfile> {
  return { ...PROFILES, ...configProfiles(config) }
}

/** Look up a model profile by name. A retired built-in runs as its replacement; any other unknown name throws. */
export function getProfile(name: string, config = modelConfig()): ModelProfile {
  const all = getAllProfiles(config)
  const profile = all[currentProfileName(name, all)]
  if (!profile) {
    throw new Error(`Unknown model profile: "${name}". Known profiles: ${Object.keys(all).sort().join(', ')}`)
  }
  return profile
}

/** Resolve a model profile by name — for direct addressing (e.g. a --reasoning flag or an A/B compare UI). */
export function aiModelByProfile(name: string, overrides?: ModelOverrides): ResolvedModel {
  return resolveProfile(getProfile(name), overrides)
}

/** What a call site asks for: a role, a configured task, or a fixed profile at an effort. */
export type ModelChoice = Role | { task: TaskId } | { profile: ProfileName; effort?: EffortOverride }

/** Resolve a ModelChoice: a role or task through the owner's config, or a profile as named. */
export function aiModelFor(choice: ModelChoice, overrides?: ModelOverrides): ResolvedModel {
  if (typeof choice === 'string') return aiModel(choice, overrides)
  if ('task' in choice) {
    const task = MODEL_TASKS.find((entry) => entry.id === choice.task)!
    const config = modelConfig()
    const profile = getProfile(taskProfile(choice.task, config), config)
    const effort = taskEffort(task, assignmentFor(task, config?.taskAssignments), profile)
    return resolveProfile(profile, effort ? { ...overrides, effort } : overrides)
  }
  return aiModelByProfile(choice.profile, choice.effort ? { ...overrides, effort: choice.effort } : overrides)
}

/**
 * Sol on its Ultrafast tier at low effort, for work a voice call is waiting on: the notebook query a capture or a
 * lookup drafts during the call (ai/voiceCall.ts). The tier costs six times Sol's standard price and buys speed, so
 * nothing outside a call uses this.
 */
export const SOL_ULTRAFAST_LOW: ModelChoice = { profile: 'default-gpt-6.1-sol-ultrafast', effort: 'low' }

/**
 * Opus 5.6 handles tags, capture links, references to dated records, memory and people-profile updates.
 * Outside voice calls it also writes the notebook queries whose caller names no task.
 * A chat names `chat-search`, which starts on this same profile until the owner picks another in By Task.
 * Pinning this profile keeps background filing independent of changes to the Reasoning role.
 * Nobody waits on filing, so a speed tier buys nothing there (Chat docs, 2026-11-30).
 */
export const OPUS: ModelChoice = { profile: OPUS_PROFILE }
