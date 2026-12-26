/** An outcome records what happened to one revision. It never grants permission. */
export interface Application {
  revision: string
  head: string
  status: 'declined' | 'canceled' | 'blocked' | 'applied' | 'verified' | 'failed'
  detail?: string
}

export function wasApplied(result?: Application) {
  return result?.status === 'applied' || result?.status === 'verified' || result?.status === 'failed'
}

export const applicationLabel: Record<Application['status'] | 'approval', string> = {
  approval: 'Ready for your approval in Codex',
  declined: 'You declined the change',
  canceled: 'Approval canceled',
  blocked: 'Couldn’t apply the change',
  applied: 'Applied locally · checks pending',
  verified: 'Applied locally · checks passed',
  failed: 'Applied locally · checks need attention',
}
