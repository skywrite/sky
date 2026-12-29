import type { AgentIdentity } from '#shared/config/types.ts'
import type { Report as BrokerReport } from './broker/protocol.ts'
import type { Selection as FolderSelection } from './folders/protocol.ts'
import type { AgentPlan, Resources } from './resources.ts'
import type { WorkPolicy } from './workPolicy.ts'

/** Both the creation form and the guest's initial profile use this brief. */
export interface AgentBrief extends Pick<AgentIdentity, 'name' | 'role'> {
  outcome?: string
  responsibilities: string
  success: string
  personality: string
}

/** Explicit host actions. Never infer a grant from a written answer. */
export interface AgentSetup {
  harness?: AgentIdentity['harness']
  workPolicy?: WorkPolicy
  folders?: FolderSelection[]
  plan?: AgentPlan
  codexModel?: string
  codingModel?: string
  useForReasoning?: boolean
  portrait?: boolean
  appearance?: string
  models?: { enabled?: boolean; dailyRequests?: number; dailyImages?: number; openRouterMaxPrice?: number }
}

/** Reserved outside the namespace of registered agent keys. */
export const selfKey = '_self'
export interface NotebookAgent extends AgentIdentity {
  key: typeof selfKey
  portraitVersion?: number
}

// This key names the agent's three permanent directories. A later display-name change must keep it.
export const agentKey = (name: string) => name.trim().toLowerCase().replace(/[ -]+/g, '-').replace(/-$/, '')
export const agentName = /^[a-zA-Z0-9][a-zA-Z0-9 -]*$/

export function policySummary(p: WorkPolicy) {
  return [
    p.checkFirst ? 'Confirm approach' : 'Start on assignment',
    p.autoComplete ? 'Finish after verification' : 'Final review',
    p.automaticCheckout ? 'Checkout within Money limits' : 'Review every order',
  ].join(' · ')
}

export const pressRelations: AgentBrief = {
  name: 'Eleanor',
  role: 'Press relations',
  responsibilities:
    'Prepare press releases when assigned a launch brief. Check claims against the supplied sources, confirm wording for quotes, and flag missing facts. Keep drafts internal. Leave publication and external messages to the owner.',
  success:
    'Deliver a sourced draft by the deadline. Identify any open questions and provide a clear revision for one final human review.',
  personality:
    'Be curious, direct and precise. Lead with the most important verified fact. Write in plain language and distinguish evidence from assumptions.',
}

export type AgentAction = 'start' | 'stop' | 'restart'
export interface MaintenanceItem {
  id: string
  at: number
  state: 'checking' | 'decision' | 'blocked' | 'verified'
  message: string
  workId?: string
  target?: string
  open?: 'automations' | 'settings/about'
}
export interface AgentSummary extends AgentBrief {
  harness?: AgentIdentity['harness']
  workPolicy?: WorkPolicy
  maintenance?: MaintenanceItem[]
  fallback?: BrokerReport['fallback']
  /** A confirmation for one registration must never apply to a replacement with the same key. */
  registration: string
  revision?: number
  plan?: AgentPlan
  actual?: Resources
  portraitRequested?: boolean
  portraitPending?: boolean
  browserSetup?: 'installing' | 'failed'
  hasCredentialBindings?: boolean
  /** The command that removes the direct credentials. SmolVM can't start the VM with both them and Sky's gateway. */
  removeCredentials?: string
  /** The VM went down by itself. */
  down?: boolean
  /** The verified VM is running, but its Sky service isn't responding. */
  unresponsive?: boolean
  /** When Sky last started this VM again after that. */
  restarted?: number
  /** The owner's last restart failed but the guest is still reachable. */
  restartError?: string
  key: string
  portraitVersion?: number
  timezone: string
  port: number
  status: 'starting' | 'stopping' | 'restarting' | 'running' | 'degraded' | 'stopped' | 'failed'
  message: string
}

export interface AgentsReport {
  codexModels?: { value: string; label: string }[]
  codingModels?: { value: string; label: string }[]
  agents: AgentSummary[]
  problems?: string[]
  timezone: string
  available: boolean
}
