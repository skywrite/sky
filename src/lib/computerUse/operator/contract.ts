import { z } from 'zod'
import type { Evidence } from '../result.ts'

// A Zod refinement keeps Unicode property escapes out of the computer_task schema sent to OpenAI.
export function hasNoControlOrFormatCharacters(text: string) {
  return !/[\p{Cc}\p{Cf}]/u.test(text)
}

// Descriptions come from the authorized window. No path, selector, key code, PID or screen point crosses this boundary.
export const plain = z.string().trim().min(1).max(160).refine(hasNoControlOrFormatCharacters)
const value = z.string().max(320).refine(hasNoControlOrFormatCharacters)
const ref = z.number().int().positive().max(160)
export const mode = z.enum(['inspect', 'background', 'foreground'])
export type Mode = z.infer<typeof mode>
export const verb = z.enum([
  'press',
  'select',
  'replace',
  'increment',
  'decrement',
  'scrollDown',
  'scrollUp',
  'click',
  'nextField',
  'previousField',
])
export type Verb = z.infer<typeof verb>
export const inputVerbs = new Set<Verb>(['click', 'nextField', 'previousField'])
export const control = z.strictObject({
  ref,
  role: plain,
  label: plain,
  parent: plain.optional(),
  value: value.optional(),
  selected: z.boolean().optional(),
  focused: z.boolean().optional(),
  enabled: z.boolean(),
  actions: z.array(verb).max(12),
  visual: z.boolean().optional(),
})
export type Control = z.infer<typeof control>
export const observation = z
  .strictObject({
    token: z.uuid(),
    scope: z.string().regex(/^[a-f0-9]{64}$/),
    app: plain,
    bundle: plain,
    window: plain,
    controls: z.array(control).max(160),
    truncated: z.boolean(),
    configuration: z.string().max(500),
  })
  .refine((s) => new Set(s.controls.map((c) => c.ref)).size === s.controls.length)
export type Observation = z.infer<typeof observation>

// Only one exact match counts. A proposed next state cannot authorize an operation.
export const condition = z.strictObject({
  app: plain.optional(),
  label: plain,
  role: plain.optional(),
  parent: plain.optional(),
  value: value.optional(),
  selected: z.boolean().optional(),
  focused: z.boolean().optional(),
})
export type Condition = z.infer<typeof condition>
export const command = z
  .strictObject({
    ref,
    verb,
    text: value.optional(),
    after: condition.optional(),
  })
  .refine((c) => (c.verb === 'replace' ? !!c.text : c.text === undefined))
export type DesktopCommand = z.infer<typeof command>
const targets = z.array(condition).min(1).max(8)
export const decision = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('act'), ...command.shape, goals: targets.optional() }),
  z.strictObject({ kind: z.literal('read'), refs: z.array(ref).min(1).max(6) }),
  z.strictObject({ kind: z.literal('wait') }),
  z.strictObject({ kind: z.literal('switch'), app: plain, refs: z.array(ref).min(1).max(6).optional() }),
  z.strictObject({ kind: z.literal('finish'), goals: targets.optional(), refs: z.array(ref).min(1).max(8) }),
  z.strictObject({ kind: z.literal('handoff'), reason: plain }),
])
export type Decision = z.infer<typeof decision>
export interface ViewRequest {
  action: 'task'
  objective: string
  mode: Mode
  app?: string
  visual: boolean
}
export interface WindowSession {
  readonly disconnected?: AbortSignal
  observe(): Promise<Observation>
  // The helper binds local approval to this observation and exact command.
  prepare(token: string, command: DesktopCommand): Promise<'ready' | 'stale'>
  dispatch(attempt: string): Promise<void>
  close(): void
}
export type OpenWindow = (input: ViewRequest, signal: AbortSignal) => Promise<WindowSession>
export interface PlannerInput {
  objective: string
  mode: Mode
  goals: Condition[]
  view: Observation
  history: string[]
  feedback?: string
  remaining: number
}
export type Planner = (input: PlannerInput, signal: AbortSignal) => Promise<unknown>
export type Step = { view: Observation; control: Control; action: DesktopCommand }
export type Progress = { kind: 'choose' | 'observe' | 'plan' | 'review' | 'act' | 'verify'; round: number }
export type VerifiedControl = Evidence & { check: 'control' }
