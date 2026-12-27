import type { Activity } from '#lib/agents/broker/protocol.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import type { MoneyStore } from '#lib/money/store.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { agentHistory } from '../agents/bridge.ts'
import type { AgentRequestHistory, RequestReceipt } from './types.ts'

const decisions = {
  changes: 'You requested changes.',
  incorporated: 'You marked this change as incorporated.',
  local: 'You chose to keep this change with the agent.',
}

function approvals(activity: Activity[], href: string): RequestReceipt[] {
  const rows: RequestReceipt[] = []
  for (const event of activity) {
    if (event.source !== 'policy' || !event.approval || event.evidence !== 'confirmed') continue
    const canceled = event.operation === 'invalidate' && event.actor === 'system'
    if (!canceled && !(event.actor === 'owner' && (event.operation === 'approve' || event.operation === 'decline')))
      continue
    const original = activity.find((a) => a.approval === event.approval && a.status === 'review')
    rows.push({
      source: 'Activity',
      title: original?.detail || event.target || 'Action approval',
      at: event.at,
      outcome: canceled ? 'withdrawn' : 'resolved',
      reason: event.detail,
      href,
    })
  }
  return rows
}

/** Read only on demand. A lost connection or a missing row is never evidence of a decision. */
export async function requestHistory(
  host: AgentsHost,
  agent: AgentSummary,
  money?: MoneyStore,
): Promise<AgentRequestHistory> {
  const { key, status } = agent
  const base = '/agents/' + encodeURIComponent(key)
  const unavailable: string[] = []
  let needsUpdate = false
  async function read(source: string, fn: () => Promise<RequestReceipt[]>): Promise<RequestReceipt[]> {
    try {
      return await fn()
    } catch {
      unavailable.push(source)
      return []
    }
  }
  const results = await Promise.all([
    read('Work', async () => {
      if (status !== 'running' && status !== 'degraded') return []
      const records = await agentHistory(host, key)
      if (!records) {
        needsUpdate = true
        return []
      }
      return records.map(({ work, ...record }) => ({
        ...record,
        source: 'Work',
        href: base + '/work/' + encodeURIComponent(work),
      }))
    }),
    read('Improvements', async () => {
      const reviews = await host.involvement?.resolved(agent)
      return (reviews ?? []).map(({ title, action, at }) => ({
        source: 'Improvements',
        title,
        at,
        outcome: 'resolved',
        reason: decisions[action],
      }))
    }),
    read('Activity', async () => {
      const activity = (await host.broker?.profile(key))?.activity
      return activity ? approvals(activity, base + '/activity') : []
    }),
    read('Software', async () => {
      const software = await host.software?.profile(key)
      if (!software || software.registration !== agent.registration) return []
      return software.history
        .filter((item) => item.reviewed)
        .map((item) => ({
          source: 'Software',
          at: item.at,
          outcome: 'resolved',
          title: item.packages.join(', ') || 'System updates',
          reason: item.message,
          href: base + '/settings/software',
        }))
    }),
    read('Money', async () => {
      if (!money) return []
      return money.read(({ orders }) =>
        orders.flatMap((order): RequestReceipt[] => {
          const { source, decision } = order
          if (
            source.kind !== 'agent' ||
            source.retired ||
            source.agentKey !== key ||
            decision.approvedBy !== 'owner' ||
            !decision.decidedAt
          )
            return []
          return [
            {
              source: 'Money',
              at: Instant.from(decision.decidedAt).epochMilliseconds,
              outcome: 'resolved',
              title: order.item.product,
              reason: order.reasonCode === 'declined' ? 'You declined the order.' : 'You approved the order.',
              href: '/money/purchases/' + encodeURIComponent(order.id),
            },
          ]
        }),
      )
    }),
  ])
  return {
    items: results
      .flat()
      .sort((a, b) => b.at - a.at)
      .slice(0, 50),
    unavailable,
    needsUpdate,
  }
}
