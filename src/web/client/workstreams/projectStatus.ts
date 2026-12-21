import type { Workstream } from '#lib/workstreams/types.ts'

export function statusGroup(state: Workstream['state']) {
  if (state === 'completed' || state === 'canceled') return 'closed'
  if (state === 'paused') return 'paused'
  return 'active'
}
