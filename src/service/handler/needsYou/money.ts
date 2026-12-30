import { formatMinor } from '#lib/money/format.ts'
import type { MoneyStore } from '#lib/money/store.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { sentence } from './rows.ts'
import type { Need } from './types.ts'
import { requestTime } from './when.ts'

/** Decisions in Money that only the owner can settle — opens the exact record and clears once resolved. */
export async function moneyRows(store: MoneyStore, now = ZonedDateTime.now()): Promise<Need[]> {
  const rows: Need[] = []
  const state = await store.read((s) => s)

  for (const card of state.agentCards ?? []) {
    if (card.status !== 'pending' && card.status !== 'uncertain') continue
    const total = formatMinor({ currency: 'USD', minor: card.amountMinor })
    const href =
      '/agents/' + encodeURIComponent(card.agentKey) + '/apps/' + card.slug + '?focus=' + encodeURIComponent(card.focus)
    const uncertain = card.status === 'uncertain'
    rows.push({
      id: 'money:card:' + card.id,
      version: card.updatedAt + ':' + card.status,
      kind: uncertain ? 'direction' : 'review',
      via: 'Money',
      time: requestTime('Requested', card.createdAt, now),
      agent: card.agentKey,
      requestState: 'blocked',
      requestCategory: uncertain ? 'problem' : 'approval',
      urgent: uncertain,
      line: sentence(
        uncertain
          ? 'Check the single-use card for {amount} with {agent}.'
          : '{agent} is requesting {amount} on a single-use card.',
        { fill: { agent: card.agentName, amount: total }, linkOf: () => href },
      ),
      type: 'page',
      href,
    })
  }
  for (const order of state.orders) {
    const isAgentProposal = order.state === 'proposed' && order.source.kind === 'agent'
    if (
      order.state !== 'needs_review' &&
      order.state !== 'unconfirmed' &&
      order.state !== 'needs_input' &&
      !isAgentProposal
    ) {
      continue
    }
    const total = formatMinor({ currency: order.pricing.currency, minor: order.pricing.totalMinor })
    const isPriceChange = order.decision.kind === 'price_change'
    const isUncertain = order.state === 'unconfirmed'
    const manual = order.state === 'needs_input'
    const text = manual
      ? `Finish checkout for {item} (${total}) directly at ${order.item.seller}.`
      : isPriceChange
        ? `Review a price change on {item} (${total} at ${order.item.seller}).`
        : isUncertain
          ? `Check whether {item} (${total}) went through at ${order.item.seller}.`
          : `${order.source.label} wants your approval to buy {item} for ${total} from ${order.item.seller}.`
    const href = `/money/purchases/${encodeURIComponent(order.id)}`
    rows.push({
      id: `money:order:${order.id}`,
      version: `${order.revision}:${order.state}`,
      kind: isUncertain ? 'direction' : isPriceChange ? 'decision' : 'review',
      via: 'Money',
      time: requestTime('Updated', order.updatedAt, now),
      ...(order.source.kind === 'agent' &&
        !order.source.retired && {
          agent: order.source.agentKey,
          requestState: 'blocked',
          requestCategory: isUncertain || manual ? 'problem' : isPriceChange ? 'decision' : 'approval',
        }),
      urgent: isUncertain || isPriceChange,
      line: sentence(text, { fill: { item: order.item.product }, linkOf: () => href }),
      type: 'page',
      href,
    })
  }

  return rows
}
