import { z } from 'zod'

// The agent only exposes its own schedule, bounded outcomes and aggregate limits.
// The owner's browser never supplies a command, a file, a guest address or a grant.
const name = z
  .string()
  .max(160)
  .regex(/^[a-z0-9][a-z0-9-]*$/)
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const minute = z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d$/)
const count = z.number().int().nonnegative()
const result = z.strictObject({
  outcome: z.enum(['acted', 'nothing', 'failed']),
  message: z.string().max(1200).optional(),
})
const check = result.extend({ utc: minute })
export type HeartbeatCheck = z.infer<typeof check>
const schedule = z.strictObject({
  name,
  state: z.enum(['active', 'paused', 'expired']),
  trigger: z.string().max(1000),
  frame: z.string().max(128),
  due: z.boolean(),
  nextUTC: minute.optional(),
  runs: z.array(check).max(50),
})
export type CheckSchedule = z.infer<typeof schedule>

export const heartbeatReport = z.strictObject({
  agent: z.string().max(80),
  protocol: z.literal(1),
  heartbeat: schedule
    .extend({
      brief: z.string().max(16000),
      revision: revision.optional(),
      grouped: z.boolean(),
      until: z.string().max(10).optional(),
    })
    .optional(),
  projects: schedule.optional(),
  planning: z
    .strictObject({
      initiative: z.boolean(),
      checkFirst: z.boolean(),
      monitorFolders: z.boolean(),
      checks: count,
      starts: count,
      checkLimit: count.optional(),
      startLimit: count.optional(),
      lastReview: z.strictObject({ utc: minute, summary: z.string().max(800) }).optional(),
      retryUTC: minute.optional(),
      nextDutyUTC: minute.optional(),
    })
    .optional(),
  manual: result.optional(),
  warning: z.string().max(600).optional(),
  legacy: z.boolean().optional(),
})
export type HeartbeatReport = z.infer<typeof heartbeatReport>
const change = { name, revision }
export const heartbeatCommandRequest = z.discriminatedUnion('action', [
  z.strictObject({ ...change, action: z.literal('run') }),
  z.strictObject({ ...change, action: z.literal('status'), status: z.enum(['active', 'paused']) }),
  z.strictObject({
    ...change,
    action: z.literal('save'),
    brief: z.string().trim().min(1).max(8000),
    // Omit the schedule to preserve complex triggers, timezone and end date.
    schedule: z
      .discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('every'),
          interval: z
            .string()
            .max(30)
            .regex(/^[1-9]\d{0,4}[mhd]$/),
        }),
        z.strictObject({ kind: z.literal('daily'), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }),
      ])
      .optional(),
  }),
])
export type HeartbeatCommandRequest = z.infer<typeof heartbeatCommandRequest>
