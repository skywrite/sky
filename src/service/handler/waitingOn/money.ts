import { formatMinor } from '#lib/money/format.ts'
import type { MoneyStore } from '#lib/money/store.ts'
import { sentence } from '../needsYou/rows.ts'
import type { WaitingRow } from './types.ts'

/** Promised deliveries, expected refunds, and pending payouts from Money. */
export async function moneyWaitingRows(store: MoneyStore, today: string): Promise<WaitingRow[]> {
  const rows: WaitingRow[] = []
  const state = await store.read((s) => s)

  for (const order of state.orders) {
    if (
      order.state === 'confirmed' &&
      (order.delivery.status === 'label_created' ||
        order.delivery.status === 'in_transit' ||
        order.delivery.status === 'issue')
    ) {
      const href = `/money/purchases/${encodeURIComponent(order.id)}`
      const issue = order.delivery.status === 'issue'
      rows.push({
        id: `money:delivery:${order.id}`,
        version: `${order.revision}:${order.delivery.status}:${order.delivery.trackingNumber ?? ''}`,
        group: issue ? 'off' : 'track',
        who: order.item.seller,
        what: order.item.product,
        line: sentence(`Waiting on {seller} to deliver ${order.item.product}.`, {
          fill: { seller: order.item.seller },
          linkOf: () => href,
        }),
        via: 'Money',
        when: {
          text: issue ? 'delivery issue' : (order.delivery.expectedWindow ?? 'in transit'),
          ...(issue ? { tone: 'late' as const } : {}),
        },
        note: order.delivery.trackingNumber
          ? `Tracking ${order.delivery.trackingNumber}${order.delivery.carrier ? ` via ${order.delivery.carrier}` : ''}.`
          : `Order ${order.merchant.orderNumber ?? order.id} confirmed.`,
        facts: [],
        href,
      })
    }

    if (
      order.returns.expectedRefundMinor !== undefined &&
      order.returns.expectedRefundMinor > order.returns.receivedRefundMinor &&
      order.returns.status !== 'none'
    ) {
      const remaining = order.returns.expectedRefundMinor - order.returns.receivedRefundMinor
      const overdue = Boolean(order.returns.expectedDate && order.returns.expectedDate < today)
      const href = `/money/purchases/${encodeURIComponent(order.id)}`
      rows.push({
        id: `money:refund:${order.id}`,
        version: `${order.returns.status}:${order.returns.receivedRefundMinor}`,
        group: overdue ? 'off' : 'track',
        who: order.item.seller,
        what: `${formatMinor({ currency: order.pricing.currency, minor: remaining })} refund for ${order.item.product}`,
        line: sentence(
          `Waiting on {seller} for ${formatMinor({ currency: order.pricing.currency, minor: remaining })} refund (${order.item.product}).`,
          {
            fill: { seller: order.item.seller },
            linkOf: () => href,
          },
        ),
        via: 'Money',
        when: {
          text: order.returns.expectedDate
            ? overdue
              ? `overdue since ${order.returns.expectedDate}`
              : `by ${order.returns.expectedDate}`
            : 'refund expected',
          ...(overdue ? { tone: 'late' as const } : {}),
        },
        note: `${formatMinor({ currency: order.pricing.currency, minor: order.returns.receivedRefundMinor })} posted of ${formatMinor({ currency: order.pricing.currency, minor: order.returns.expectedRefundMinor })} expected.`,
        facts: [],
        href,
      })
    }
  }

  return rows
}
