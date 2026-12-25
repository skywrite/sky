import { Button } from '@mantine/core'
import { useState } from 'react'
import type { PurchaseOrder } from '#lib/money/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { formatMoney, shortDateTime } from './format.ts'
import { BackIcon } from './MoneyIcons.tsx'
import { moneyRequest } from './request.ts'
import { moneyHref } from './routes.ts'
import type { MoneyWorkspace } from './types.ts'

export function PurchaseDetailView({
  order,
  workspace,
  hideAmounts,
  navigate,
  onOpenReview,
  onChanged,
}: {
  order: PurchaseOrder | undefined
  workspace: MoneyWorkspace
  hideAmounts: boolean
  navigate: (to: string) => void
  onOpenReview: (order: PurchaseOrder) => void
  onChanged: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!order) {
    return (
      <>
        <a
          className="sky-m-back"
          href={moneyHref('activity')}
          onClick={(e) => inPlace(e, () => navigate(moneyHref('activity')))}
        >
          <BackIcon /> Activity
        </a>
        <p style={{ color: 'var(--sky-dim)' }}>This purchase record could not be found.</p>
      </>
    )
  }

  const wallet = workspace.wallets.find((w) => w.id === order.walletId)
  const cardAttempt = [...order.attempts].reverse().find((a) => a.kind === 'card_issue' && a.cardLast4)
  const netMinor = Math.max(0, order.pricing.totalMinor - order.returns.receivedRefundMinor)

  const runAction = async (fn: () => Promise<void>, successMessage: string) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      onChanged(successMessage)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.')
    } finally {
      setBusy(false)
    }
  }

  const checkStatus = () =>
    runAction(async () => {
      await moneyRequest(`/purchases/${encodeURIComponent(order.id)}/check`, { method: 'POST' })
    }, 'Checked order and card status.')

  const markDelivered = () =>
    runAction(async () => {
      await moneyRequest(`/purchases/${encodeURIComponent(order.id)}/delivery`, {
        method: 'POST',
        body: JSON.stringify({ status: 'delivered' }),
      })
    }, 'Marked order as delivered.')

  const statusTone =
    order.state === 'unconfirmed' || order.state === 'needs_review' || order.state === 'needs_input'
      ? 'amber'
      : order.state === 'confirmed'
        ? 'green'
        : order.state === 'blocked'
          ? 'danger'
          : undefined

  const statusText =
    order.state === 'unconfirmed'
      ? 'Waiting on store confirmation'
      : order.state === 'needs_review'
        ? 'Needs your review'
        : order.state === 'needs_input'
          ? 'Needs action at store'
          : order.state === 'confirmed'
            ? order.delivery.status === 'delivered'
              ? 'Delivered · Receipt verified'
              : 'Confirmed · Receipt verified'
            : order.state === 'cancelled'
              ? 'Declined · Nothing charged'
              : order.state.replace('_', ' ')

  return (
    <>
      <a
        className="sky-m-back"
        href={moneyHref('activity')}
        onClick={(e) => inPlace(e, () => navigate(moneyHref('activity')))}
      >
        <BackIcon /> Activity
      </a>

      <div className="sky-m-detail-head">
        <div>
          <h1>{order.item.product}</h1>
          <div className="sky-m-detail-sub">
            <span>{order.item.seller}</span>
            {order.item.variant && (
              <>
                <span>·</span>
                <span>{order.item.variant}</span>
              </>
            )}
            <span>·</span>
            <span className="sky-m-status" data-tone={statusTone}>
              <span className="sky-m-dot" />
              {statusText}
            </span>
          </div>
        </div>
        <div className="sky-m-head-actions">
          {(order.state === 'proposed' || order.state === 'quoted' || order.state === 'needs_review') && (
            <Button variant="primary" size="compact-md" onClick={() => onOpenReview(order)}>
              Review terms
            </Button>
          )}
          {order.state === 'unconfirmed' && (
            <Button variant="primary" size="compact-md" loading={busy} onClick={() => void checkStatus()}>
              Check order status
            </Button>
          )}
          {order.state === 'confirmed' && order.delivery.status !== 'delivered' && (
            <Button variant="secondary" size="compact-sm" loading={busy} onClick={() => void markDelivered()}>
              Mark delivered
            </Button>
          )}
          {order.item.url && (
            <Button
              component="a"
              href={order.item.url}
              target="_blank"
              rel="noreferrer"
              variant="secondary"
              size="compact-sm"
            >
              Open at store
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="sky-m-error" role="alert">
          {error}
        </div>
      )}

      {order.state === 'unconfirmed' && (
        <section className="sky-m-block sky-m-block-pad" data-tone="amber">
          <div className="sky-m-block-title" style={{ marginBottom: 6 }}>
            The order may have gone through
          </div>
          <p style={{ fontSize: 15.5, color: 'var(--sky-text-2)', lineHeight: 1.55 }}>
            {order.reasonMessage ?? 'The store did not confirm before the connection ended.'} Checking status is
            read-only — it will never submit a second order or issue another card.
          </p>
        </section>
      )}

      {order.state === 'needs_input' && (
        <section className="sky-m-block sky-m-block-pad" data-tone="amber">
          <div className="sky-m-block-title" style={{ marginBottom: 6 }}>
            Finish this checkout directly at the store
          </div>
          <p style={{ fontSize: 15.5, color: 'var(--sky-text-2)', lineHeight: 1.55 }}>
            {order.reasonMessage ?? 'This checkout requires manual confirmation at the store.'} Any unused Privacy card
            has been closed and your budget reservation was released.
          </p>
        </section>
      )}

      <dl className="sky-m-receipt">
        <div className="sky-m-receipt-row">
          <dt>Item ({order.item.quantity})</dt>
          <dd>{formatMoney(order.pricing.itemMinor, order.pricing.currency, { hide: hideAmounts })}</dd>
        </div>
        <div className="sky-m-receipt-row">
          <dt>Shipping</dt>
          <dd>
            {order.pricing.shippingMinor > 0
              ? formatMoney(order.pricing.shippingMinor, order.pricing.currency, { hide: hideAmounts })
              : 'Free'}
          </dd>
        </div>
        <div className="sky-m-receipt-row">
          <dt>Tax</dt>
          <dd>{formatMoney(order.pricing.taxMinor, order.pricing.currency, { hide: hideAmounts })}</dd>
        </div>
        {order.returns.receivedRefundMinor > 0 && (
          <div className="sky-m-receipt-row">
            <dt>Posted refund</dt>
            <dd style={{ color: 'var(--sky-m-green)' }}>
              -{formatMoney(order.returns.receivedRefundMinor, order.pricing.currency, { hide: hideAmounts })}
            </dd>
          </div>
        )}
        <div className="sky-m-receipt-row sky-m-receipt-total">
          <dt>{order.returns.receivedRefundMinor > 0 ? 'Final cost' : 'Total'}</dt>
          <dd>{formatMoney(netMinor, order.pricing.currency, { hide: hideAmounts })}</dd>
        </div>
      </dl>

      <dl className="sky-m-receipt" style={{ marginTop: 26 }}>
        <div className="sky-m-receipt-row">
          <dt>Payment method</dt>
          <dd>
            {cardAttempt
              ? `${wallet ? `${wallet.label} · ` : ''}Single-use card •••• ${cardAttempt.cardLast4}${cardAttempt.cardLimitMinor ? ` (cap ${formatMoney(cardAttempt.cardLimitMinor, order.pricing.currency, { hide: hideAmounts })})` : ''}${cardAttempt.cardState ? ` · ${cardAttempt.cardState}` : ''}`
              : (wallet?.label ?? 'Not selected yet')}
          </dd>
        </div>
        <div className="sky-m-receipt-row">
          <dt>Ship to</dt>
          <dd>
            {order.delivery.recipientLabel ?? 'Not set'}
            {order.delivery.addressSnapshot && (
              <span style={{ color: 'var(--sky-dim)' }}> ({order.delivery.addressSnapshot})</span>
            )}
          </dd>
        </div>
        <div className="sky-m-receipt-row">
          <dt>Initiated by</dt>
          <dd>{order.source.label}</dd>
        </div>
        {order.merchant.orderNumber && (
          <div className="sky-m-receipt-row">
            <dt>Order number</dt>
            <dd>#{order.merchant.orderNumber}</dd>
          </div>
        )}
      </dl>

      <section className="sky-m-section">
        <span className="sky-m-section-label">History</span>
        <ul className="sky-m-timeline">
          {order.evidence.map((ev) => (
            <li key={ev.id} data-kind={ev.verified ? 'verified' : 'warn'}>
              <span>{ev.fact}</span>
              <span className="sky-m-timeline-time">{shortDateTime(ev.eventAt)}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
