import { z } from 'zod'

// Interactive handoffs use the person's coding tool and credentials. They never grant
// the unattended agent its permissions, or start a new terminal during synchronization.
export const harnesses = ['codex', 'claude', 'pi'] as const
export type CodingHarness = (typeof harnesses)[number]
export class DesktopError extends Error {}
export const harnessNames = { codex: 'Codex', claude: 'Claude Code', pi: 'Pi' } as const
export const destination = z.strictObject({
  terminal: z.literal('herdr'),
  space: z.string().min(1).max(200),
  harness: z.enum(harnesses),
})
export type Destination = z.infer<typeof destination>
export const reviewDefaults = z.strictObject({
  harness: destination.shape.harness,
  space: destination.shape.space.nullable(),
  background: z.boolean(),
})
export type ReviewDefaults = z.infer<typeof reviewDefaults>
export interface DesktopOptions {
  spaces: { id: string; name: string }[]
  spaceProblem?: string
  harnesses: CodingHarness[]
  /** Last successful launch, used until the owner saves explicit defaults. */
  preferred?: Destination
  defaults?: ReviewDefaults
}

export function reviewSelection({ defaults, preferred, harnesses, spaces }: DesktopOptions): ReviewDefaults {
  if (defaults) return defaults
  return {
    harness: preferred && harnesses.includes(preferred.harness) ? preferred.harness : (harnesses[0] ?? 'codex'),
    space: spaces.find((s) => s.id === preferred?.space)?.id ?? null,
    background: false,
  }
}

export interface Handoff {
  folder: string
  name: string
  task: string
  /** A single local Codex launch can speak only for this pending review. */
  discussion?: { agent: string; registration: string; version: string; launch: string }
}
export interface Session {
  destination: Destination
  terminal: string
  /** Older Codex tabs only have discussion tools. */
  approval?: true
}
export interface CodingDesktop {
  options: () => Promise<DesktopOptions>
  saveDefaults: (defaults: ReviewDefaults | null) => Promise<DesktopOptions>
  open: (where: Destination, handoff: Handoff, focus: boolean) => Promise<Session>
  focus: (session: Session) => Promise<boolean>
}
