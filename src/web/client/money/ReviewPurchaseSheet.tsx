import { Button, Modal } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { PrivateDeliveryAddress, PurchaseOrder, WalletRecord } from '#lib/money/types.ts'
import { formatMoney } from './format.ts'
import { moneyRequest } from './request.ts'

export function ReviewPurchaseSheet({
  order,
  wallets,
  addresses,
  hideAmounts,
  onClose,
  onAddAddress,
  onCompleted,
}: {
  order: PurchaseOrder | null
  wallets: WalletRecord[]
  addresses: PrivateDeliveryAddress[]
  hideAmounts: boolean
  onClose: () => void
  onAddAddress: () => void
  onCompleted: (updated: PurchaseOrder, message: string) => void
}) {
  const [walletId, setWalletId] = useState('')
  const [addressId, setAddressId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const connectedWallets = wallets.filter((w) => w.connectionStatus !== 'disconnected')

  useEffect(() => {
    if (!order) return
    const firstConnected = wallets.find((w) => w.connectionStatus === 'connected' && !w.pausedLocally) ?? wallets[0]
    setWalletId(order.walletId ?? firstConnected?.id ?? '')
    setAddressId(order.delivery.addressId ?? addresses.find((a) => a.preferred)?.id ?? addresses[0]?.id ?? '')
    setError(null)
    setBusy(false)
  }, [order, wallets, addresses])

  if (!order) return null

  const totalLabel = formatMoney(order.pricing.totalMinor, order.pricing.currency, { hide: hideAmounts })
  const prevLabel =
    order.previousTotalMinor !== undefined && order.previousTotalMinor !== order.pricing.totalMinor
      ? formatMoney(order.previousTotalMinor, order.pricing.currency, { hide: hideAmounts })
      : null

  const needsCeiling =
    order.environment === 'live' && order.pricing.currency === 'USD' && order.pricing.totalMinor % 100 !== 0
  const ceilingLabel = needsCeiling
    ? formatMoney(Math.ceil(order.pricing.totalMinor / 100) * 100, 'USD', { hide: hideAmounts })
    : totalLabel

  const approve = async () => {
    setBusy(true)
    setError(null)
    try {
      const updated = await moneyRequest<PurchaseOrder>(`/purchases/${encodeURIComponent(order.id)}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          requestId: `owner-${crypto.randomUUID().slice(0, 12)}`,
          quoteRevision: order.revision,
          walletId: walletId || undefined,
          addressId: addressId || undefined,
        }),
      })
      const msg =
        updated.state === 'confirmed'
          ? `Bought ${updated.item.product}${updated.merchant.orderNumber ? ` — order #${updated.merchant.orderNumber}` : ''}.`
          : updated.reasonMessage || `Order updated: ${updated.state.replace('_', ' ')}.`
      onCompleted(updated, msg)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete checkout.')
    } finally {
      setBusy(false)
    }
  }

  const decline = async () => {
    setBusy(true)
    setError(null)
    try {
      const updated = await moneyRequest<PurchaseOrder>(`/purchases/${encodeURIComponent(order.id)}/decline`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Declined by owner in review.' }),
      })
      onCompleted(updated, `Declined ${order.item.product}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not decline this order.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal opened onClose={onClose} title={order.item.product} centered size={500}>
      <div className="sky-m-sheet-body">
        <p style={{ color: 'var(--sky-dim)', fontSize: 15, marginTop: -8 }}>
          {order.item.seller}
          {order.item.variant ? ` · ${order.item.variant}` : ''} · Qty {order.item.quantity}
        </p>

        {prevLabel && (
          <div className="sky-m-diff-note">
            <strong>Price changed before checkout:</strong> {prevLabel} → {totalLabel}.{' '}
            {order.reasonMessage ?? 'Nothing was charged.'}
          </div>
        )}

        {error && (
          <div className="sky-m-error" style={{ marginTop: 0 }} role="alert">
            {error}
          </div>
        )}

        <div className="sky-m-sheet-rows">
          <div className="sky-m-sheet-row">
            <label htmlFor="review-wallet">Pay with</label>
            {connectedWallets.length > 0 ? (
              <select id="review-wallet" value={walletId} onChange={(e) => setWalletId(e.target.value)}>
                {connectedWallets.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.label} ({w.maskedIdentity})
                  </option>
                ))}
              </select>
            ) : (
              <span>Connect Privacy.com first</span>
            )}
          </div>

          <div className="sky-m-sheet-row">
            <label htmlFor="review-address">Ship to</label>
            {addresses.length > 0 ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <select id="review-address" value={addressId} onChange={(e) => setAddressId(e.target.value)}>
                  <option value="">{order.delivery.recipientLabel || 'Choose shipping address'}</option>
                  {addresses.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.personName} · {a.label}
                    </option>
                  ))}
                </select>
                <button type="button" className="sky-m-link" style={{ fontSize: 13 }} onClick={onAddAddress}>
                  + New
                </button>
              </div>
            ) : (
              <button type="button" className="sky-m-link" style={{ fontSize: 14.5 }} onClick={onAddAddress}>
                + Add shipping address
              </button>
            )}
          </div>

          <div className="sky-m-sheet-row">
            <label>Breakdown</label>
            <span style={{ color: 'var(--sky-text-2)', fontVariantNumeric: 'tabular-nums' }}>
              {formatMoney(order.pricing.itemMinor, order.pricing.currency, { hide: hideAmounts })} item ·{' '}
              {order.pricing.shippingMinor
                ? `${formatMoney(order.pricing.shippingMinor, order.pricing.currency, { hide: hideAmounts })} ship`
                : 'free ship'}{' '}
              · {formatMoney(order.pricing.taxMinor, order.pricing.currency, { hide: hideAmounts })} tax
            </span>
          </div>
        </div>

        <div className="sky-m-sheet-total">
          <span>Total</span>
          <strong>{totalLabel}</strong>
        </div>

        <p className="sky-m-sheet-foot">
          {needsCeiling
            ? `Sky issues a single-use Privacy card capped at ${ceilingLabel} (whole-dollar ceiling for ${totalLabel}). Your card and address stay private from ${order.source.label}.`
            : `Sky issues a single-use Privacy card capped at ${totalLabel}. Your card and address stay private from ${order.source.label}.`}
        </p>

        <div className="sky-m-sheet-actions">
          {order.item.url && (
            <Button component="a" href={order.item.url} target="_blank" rel="noreferrer" variant="secondary">
              Open at store
            </Button>
          )}
          <Button variant="primary-quiet" disabled={busy} onClick={() => void decline()}>
            Decline
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void approve()}>
            Buy for {totalLabel}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
