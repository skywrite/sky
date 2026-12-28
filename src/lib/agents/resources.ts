import { z } from 'zod'

export const budgetFields = [
  { key: 'steps', label: 'Steps per attempt', value: 40, max: 200 },
  { key: 'runsPerDay', label: 'Attempts per assignment per day', value: undefined, max: 96 },
  { key: 'checksPerDay', label: 'Heartbeat plans per day', value: undefined, max: 288 },
  { key: 'startsPerDay', label: 'New assignments per day', value: undefined, max: 96 },
] as const

export type BudgetKey = (typeof budgetFields)[number]['key']
export const budgetDefaults = Object.fromEntries(budgetFields.map(({ key, value }) => [key, value])) as {
  steps: number
} & Partial<Record<BudgetKey, number>>

// Share the same bounds between setup, saved profiles and the guest's per-attempt budget.
export const workLimits = z.strictObject({
  minutes: z.number().int().min(1).max(240),
  missions: z.number().int().min(1).max(32),
  steps: z.number().int().min(1).max(200).optional(),
  runsPerDay: z.number().int().min(1).max(96).optional(),
  checksPerDay: z.number().int().min(1).max(288).optional(),
  startsPerDay: z.number().int().min(1).max(96).optional(),
})
export const resources = z.strictObject({
  cpus: z.number().int().min(1).max(32),
  memory: z.number().int().min(1024).max(131072),
  storage: z.number().int().min(24).max(1024),
  overlay: z.number().int().min(8).max(512),
})
export const planSchema = z.strictObject({ machine: resources, work: workLimits })
export type Resources = z.infer<typeof resources>
export type AgentPlan = z.infer<typeof planSchema>
export const plans = {
  Standard: { machine: { cpus: 2, memory: 4096, storage: 24, overlay: 8 }, work: { minutes: 20, missions: 4 } },
  Developer: { machine: { cpus: 4, memory: 8192, storage: 48, overlay: 16 }, work: { minutes: 60, missions: 8 } },
  'Heavy Coding': {
    machine: { cpus: 8, memory: 16384, storage: 100, overlay: 32 },
    work: { minutes: 180, missions: 20 },
  },
} satisfies Record<string, AgentPlan>

export function planName(plan: AgentPlan) {
  return (
    Object.entries(plans).find(
      ([, candidate]) =>
        sameMachine(candidate.machine, plan.machine) &&
        candidate.work.minutes === plan.work.minutes &&
        candidate.work.missions === plan.work.missions &&
        budgetFields.every(({ key, value }) => (plan.work[key] ?? value) === value),
    )?.[0] ?? 'Custom'
  )
}

export function sameMachine(a: Resources, b: Resources) {
  return a.cpus === b.cpus && a.memory === b.memory && a.storage === b.storage && a.overlay === b.overlay
}

export interface MachineSample {
  cpu?: number
  usedMiB?: number
  diskUsedGiB?: number
  diskTotalGiB?: number
}
