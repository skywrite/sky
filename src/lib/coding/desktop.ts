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
export interface DesktopOptions {
  spaces: { id: string; name: string }[]
  harnesses: CodingHarness[]
  preferred?: Destination
}

export interface Handoff {
  folder: string
  name: string
  task: string
}
export interface Session {
  destination: Destination
  terminal: string
}
export interface CodingDesktop {
  options: () => Promise<DesktopOptions>
  open: (where: Destination, handoff: Handoff, focus: boolean) => Promise<Session>
  focus: (session: Session) => Promise<boolean>
}
