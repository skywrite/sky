import { Button } from '@mantine/core'
import { useState } from 'react'
import type { PurchaseOrder } from '#lib/money/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { formatMoney, shortDateTime } from './format.ts'
import { AlertIcon, BagIcon, ChevronIcon } from './MoneyIcons.tsx'
import { moneyHref } from './routes.ts'
import type { MoneyWorkspace } from './types.ts'

export function ActivityView({
  workspace,
  hideAmounts,
  navigate,
  onOpenReview,
  onOpenConnect,
  onOpenAddress,
}: {
  workspace: MoneyWorkspace
  hideAmounts: boolean
  navigate: (to: string) => void
  onOpenReview: (order: PurchaseOrder) => void
  onOpenConnect: () => void
  onOpenAddress: () => void
}) {
  const [filter, setFilter] = useState<'all' | 'open' | 'delivered'>('all')
  const [search, setSearch] = useState('')

  const isFirstVisit =
    workspace.orders.length === 0 &&
    workspace.wallets.length === 0 &&
    workspace.deliveryAddresses.length === 0 &&
    !workspace.privacyConnected

  if (isFirstVisit) {
    return (
      <>
        <p className="sky-m-glance">
          Let agents buy things for you, <strong>on your terms</strong>.
        </p>
        <p className="sky-m-lead">
          Connect Privacy.com, save a shipping address, and choose whether each agent asks your approval every time or
          buys within your rules.
        </p>

        <section className="sky-m-block">
          <div className="sky-m-block-head">
            <div className="sky-m-block-title">Get Started</div>
          </div>
          <div className="sky-m-list">
            <div
              className="sky-m-row"
              data-clickable="true"
              role="button"
              tabIndex={0}
              onClick={onOpenConnect}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onOpenConnect()
                }
              }}
            >
              <span className="sky-m-step-num">1</span>
              <div className="sky-m-row-copy">
                <div className="sky-m-row-title">
                  {workspace.privacyConnected ? 'Privacy.com connected' : 'Connect Privacy.com'}
                </div>
                <div className="sky-m-row-sub">
                  Issue single-use virtual cards from your checking account — API key stored in Keychain.
                </div>
              </div>
              <span className="sky-m-status" data-tone={workspace.privacyConnected ? 'green' : undefined}>
                {workspace.privacyConnected ? 'Connected' : 'Connect'}
              </span>
              <ChevronIcon />
            </div>

            <div
              className="sky-m-row"
              data-clickable="true"
              role="button"
              tabIndex={0}
              onClick={onOpenAddress}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onOpenAddress()
                }
              }}
            >
              <span className="sky-m-step-num">2</span>
              <div className="sky-m-row-copy">
                <div className="sky-m-row-title">Add a shipping address</div>
                <div className="sky-m-row-sub">
                  Stored privately outside your notebook. Agents only see the label, never your street address.
                </div>
              </div>
              <span className="sky-m-status">Add address</span>
              <ChevronIcon />
            </div>

            <a
              className="sky-m-row"
              data-clickable="true"
              href={moneyHref('agents')}
              onClick={(e) => inPlace(e, () => navigate(moneyHref('agents')))}
            >
              <span className="sky-m-step-num">3</span>
              <div className="sky-m-row-copy">
                <div className="sky-m-row-title">Choose which agents can buy</div>
                <div className="sky-m-row-sub">
                  Every agent starts Off. Require approval on every purchase, or set automatic buying rules.
                </div>
              </div>
              <span className="sky-m-status">
                {workspace.agents.length} {workspace.agents.length === 1 ? 'agent' : 'agents'}
              </span>
              <ChevronIcon />
            </a>
          </div>
        </section>
      </>
    )
  }

  const currentMonth = workspace.asOf.slice(0, 7)
  const needs = workspace.orders.filter(
    (o) =>
      o.state === 'needs_review' ||
      o.state === 'unconfirmed' ||
      o.state === 'needs_input' ||
      o.state === 'quoted' ||
      o.state === 'proposed',
  )
  const rest = workspace.orders.filter((o) => !needs.some((n) => n.id === o.id))

  const q = search.trim().toLowerCase()
  const filtered = rest.filter((o) => {
    if (filter === 'open' && !(o.state === 'confirmed' && o.delivery.status !== 'delivered')) return false
    if (filter === 'delivered' && o.delivery.status !== 'delivered') return false
    if (
      q &&
      !`${o.item.product} ${o.item.seller} ${o.source.label} ${o.merchant.orderNumber ?? ''}`.toLowerCase().includes(q)
    ) {
      return false
    }
    return true
  })

  const totalSpent = workspace.orders
    .filter((o) => o.state === 'confirmed' && (o.merchant.confirmedAt ?? o.createdAt).slice(0, 7) === currentMonth)
    .reduce((sum, o) => sum + Math.max(0, o.pricing.totalMinor - o.returns.receivedRefundMinor), 0)
  const totalHeld = workspace.orders
    .filter((o) => o.reservation.active)
    .reduce((sum, o) => sum + o.reservation.amountMinor, 0)
  const activeAgents = workspace.agents.filter((a) => !a.grant.paused && a.grant.level !== 'off').length

  const statusFor = (o: PurchaseOrder): { text: string; tone?: 'green' | 'amber' | 'danger' } => {
    if (o.state === 'cancelled') return { text: 'Declined' }
    if (o.state === 'blocked') return { text: 'Blocked', tone: 'danger' }
    if (o.returns.receivedRefundMinor > 0) {
      return {
        text: `Refunded ${formatMoney(o.returns.receivedRefundMinor, o.pricing.currency, { hide: hideAmounts })}`,
        tone: 'green',
      }
    }
    if (o.delivery.status === 'delivered') return { text: 'Delivered', tone: 'green' }
    if (o.delivery.status === 'in_transit') return { text: o.delivery.expectedWindow || 'On the way' }
    if (o.state === 'confirmed') return { text: 'Confirmed', tone: 'green' }
    return { text: o.state.replace('_', ' ') }
  }

  return (
    <>
      <p className="sky-m-glance">
        <strong>{formatMoney(totalSpent, 'USD', { hide: hideAmounts })} spent</strong> this month
        {totalHeld > 0 ? (
          <>
            , <strong>{formatMoney(totalHeld, 'USD', { hide: hideAmounts })} held</strong>
          </>
        ) : null}
        {needs.length > 0 ? (
          <>
            , and{' '}
            <strong>
              {needs.length} {needs.length === 1 ? 'order needs you' : 'orders need you'}
            </strong>
            .
          </>
        ) : (
          '. Everything is caught up.'
        )}
      </p>

      <div className="sky-m-glance-meta">
        <span>
          {workspace.wallets.length} payment {workspace.wallets.length === 1 ? 'method' : 'methods'}
        </span>
        <span>
          {workspace.deliveryAddresses.length} shipping{' '}
          {workspace.deliveryAddresses.length === 1 ? 'address' : 'addresses'}
        </span>
        <span>
          {activeAgents} {activeAgents === 1 ? 'agent' : 'agents'} enabled
        </span>
        <span>Updated {shortDateTime(workspace.asOf)}</span>
      </div>

      {needs.length > 0 && (
        <section className="sky-m-block" data-tone="amber">
          <div className="sky-m-block-head">
            <div className="sky-m-block-title">
              Needs You <span className="sky-m-block-count">{needs.length}</span>
            </div>
          </div>
          <div className="sky-m-list">
            {needs.map((o) => {
              const isUncertain = o.state === 'unconfirmed'
              const isPrice =
                o.decision.kind === 'price_change' &&
                o.previousTotalMinor !== undefined &&
                o.previousTotalMinor !== o.pricing.totalMinor
              const detailHref = moneyHref('purchases', o.id)
              return (
                <div
                  key={o.id}
                  className="sky-m-row sky-m-row-no-chevron"
                  data-clickable="true"
                  onClick={() => (isUncertain ? navigate(detailHref) : onOpenReview(o))}
                >
                  <span className="sky-m-row-icon" data-tone="amber">
                    {isUncertain ? <AlertIcon /> : <BagIcon />}
                  </span>
                  <div className="sky-m-row-copy">
                    <div className="sky-m-row-title">
                      <span>{o.item.product}</span>
                    </div>
                    <div className="sky-m-row-sub">
                      {isPrice
                        ? `${o.item.seller} · Went from ${formatMoney(o.previousTotalMinor!, o.pricing.currency, { hide: hideAmounts })} to ${formatMoney(o.pricing.totalMinor, o.pricing.currency, { hide: hideAmounts })} · ${o.source.label}`
                        : isUncertain
                          ? `${o.item.seller} · ${o.reasonMessage ?? 'Store timed out after checkout — check before retrying'}`
                          : `${o.item.seller} · ${o.reasonMessage ?? `Requested by ${o.source.label}`}`}
                    </div>
                  </div>
                  <div className="sky-m-row-val sky-m-row-val-inline">
                    <span className="sky-m-amount">
                      {formatMoney(o.pricing.totalMinor, o.pricing.currency, { hide: hideAmounts })}
                    </span>
                    <Button
                      size="compact-sm"
                      variant="secondary"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (isUncertain) navigate(detailHref)
                        else onOpenReview(o)
                      }}
                    >
                      {isUncertain ? 'Check status' : 'Review'}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}

      <section className="sky-m-section">
        <div className="sky-m-section-head">
          <span className="sky-m-section-label">Purchases</span>
          <div className="sky-m-filter-bar">
            <div className="sky-m-filter-tabs">
              <button type="button" data-active={filter === 'all'} onClick={() => setFilter('all')}>
                All
              </button>
              <button type="button" data-active={filter === 'open'} onClick={() => setFilter('open')}>
                On the way
              </button>
              <button type="button" data-active={filter === 'delivered'} onClick={() => setFilter('delivered')}>
                Delivered
              </button>
            </div>
            <input
              className="sky-m-search"
              placeholder="Search purchases…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        {filtered.length > 0 ? (
          <div className="sky-m-list">
            {filtered.map((o) => {
              const prof = workspace.profiles.find((p) => p.id === o.profileId)
              const st = statusFor(o)
              const net = Math.max(0, o.pricing.totalMinor - o.returns.receivedRefundMinor)
              const href = moneyHref('purchases', o.id)
              return (
                <a
                  key={o.id}
                  className="sky-m-row"
                  data-clickable="true"
                  href={href}
                  onClick={(e) => inPlace(e, () => navigate(href))}
                >
                  <span className="sky-m-row-icon">
                    <BagIcon />
                  </span>
                  <div className="sky-m-row-copy">
                    <div className="sky-m-row-title">
                      <span>{o.item.product}</span>
                    </div>
                    <div className="sky-m-row-sub">
                      {o.item.seller} · {o.source.label}
                      {prof ? ` · ${prof.name}` : ''} · {shortDateTime(o.updatedAt)}
                    </div>
                  </div>
                  <div className="sky-m-row-val">
                    <span className="sky-m-amount">{formatMoney(net, o.pricing.currency, { hide: hideAmounts })}</span>
                    <span className="sky-m-status" data-tone={st.tone}>
                      {st.text}
                    </span>
                  </div>
                  <ChevronIcon />
                </a>
              )
            })}
          </div>
        ) : (
          <p style={{ padding: '26px 0', color: 'var(--sky-dim)', fontSize: 15.5 }}>
            {rest.length === 0
              ? 'Completed purchases will appear here with receipts.'
              : 'No purchases match that filter.'}
          </p>
        )}
      </section>
    </>
  )
}
