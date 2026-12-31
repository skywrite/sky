import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { AgentPermissionLevel } from '#lib/money/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { minorToInputString, parseMoneyInput } from './format.ts'
import { BackIcon } from './MoneyIcons.tsx'
import { moneyRequest } from './request.ts'
import { moneyHref } from './routes.ts'
import type { MoneyWorkspace, WorkspaceAgent } from './types.ts'

type UiMode = 'off' | 'execute_review' | 'buy_within_limits'

const MODES: ReadonlyArray<{ id: UiMode; title: string; desc: string }> = [
  { id: 'off', title: 'Off', desc: 'Cannot request or make purchases.' },
  {
    id: 'execute_review',
    title: 'Approve every purchase',
    desc: 'Requests your approval for every purchase. Nothing is charged until you approve it.',
  },
  {
    id: 'buy_within_limits',
    title: 'Buy automatically',
    desc: 'Buys automatically when all rules match; asks for your approval on everything else.',
  },
]

function toUiMode(level: AgentPermissionLevel): UiMode {
  if (level === 'buy_within_limits') return 'buy_within_limits'
  if (level === 'execute_review' || level === 'propose') return 'execute_review'
  return 'off'
}

export function AgentDetailView({
  agent,
  workspace,
  navigate,
  onChanged,
  embedded = false,
}: {
  agent: WorkspaceAgent | undefined
  workspace: MoneyWorkspace
  hideAmounts?: boolean
  navigate: (to: string) => void
  onChanged: (message: string) => void
  embedded?: boolean
}) {
  const [mode, setMode] = useState<UiMode>('off')
  const [paused, setPaused] = useState(false)
  const [walletId, setWalletId] = useState('')
  const [defaultAddressId, setDefaultAddressId] = useState('')
  const [autoUpTo, setAutoUpTo] = useState('')
  const [perOrder, setPerOrder] = useState('')
  const [monthly, setMonthly] = useState('')
  const [sellers, setSellers] = useState('')
  const [sellerDomains, setSellerDomains] = useState('')
  const [allowedAddressIds, setAllowedAddressIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!agent) return
    const g = agent.grant
    const legacyProfile = g.profileId ? workspace.profiles.find((p) => p.id === g.profileId) : undefined
    setMode(toUiMode(g.level))
    setPaused(g.paused)
    setWalletId(g.walletId ?? legacyProfile?.walletId ?? '')
    setDefaultAddressId(g.defaultAddressId ?? legacyProfile?.defaultAddressId ?? '')
    setAutoUpTo(g.autoApproveUpToMinor !== null ? minorToInputString(g.autoApproveUpToMinor, g.currency) : '')
    setPerOrder(g.perOrderCapMinor !== null ? minorToInputString(g.perOrderCapMinor, g.currency) : '')
    setMonthly(g.monthlyCapMinor !== null ? minorToInputString(g.monthlyCapMinor, g.currency) : '')
    setSellers(g.allowedSellers.join(', '))
    setSellerDomains((g.allowedSellerDomains ?? []).join(', '))
    setAllowedAddressIds(g.allowedRecipients)
    setError(null)
  }, [agent, workspace.profiles])

  if (!agent) {
    return (
      <>
        {!embedded && (
          <a
            className="sky-m-back"
            href={moneyHref('agents')}
            onClick={(e) => inPlace(e, () => navigate(moneyHref('agents')))}
          >
            <BackIcon /> Agents
          </a>
        )}
        <p style={{ color: 'var(--sky-dim)' }}>Agent purchasing details could not be found.</p>
      </>
    )
  }

  const enabled = mode !== 'off'
  const isAuto = mode === 'buy_within_limits'
  const currency = agent.grant.currency || 'USD'
  const connectedWallets = workspace.wallets.filter((w) => w.connectionStatus !== 'disconnected')
  const sellerList = sellers
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const domainList = sellerDomains
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const toggleAddress = (id: string) => {
    setAllowedAddressIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))
  }

  const save = async (overridePaused?: boolean) => {
    const perOrderMinor = isAuto && perOrder.trim() ? parseMoneyInput(perOrder, currency) : null
    const monthlyMinor = isAuto && monthly.trim() ? parseMoneyInput(monthly, currency) : null
    const autoMinor = isAuto && autoUpTo.trim() ? parseMoneyInput(autoUpTo, currency) : null

    if (
      (isAuto && perOrder.trim() && (perOrderMinor === null || perOrderMinor < 0)) ||
      (isAuto && monthly.trim() && (monthlyMinor === null || monthlyMinor < 0)) ||
      (isAuto && autoUpTo.trim() && (autoMinor === null || autoMinor < 0))
    ) {
      setError('Enter valid dollar amounts (or leave blank for no limit).')
      return
    }
    if (isAuto && !walletId) {
      setError('Choose a connected payment method before enabling automatic buying.')
      return
    }
    if (isAuto && autoMinor === null && monthlyMinor === null) {
      setError(
        'Set an auto-approve per-order limit or a monthly auto-buy budget (or choose Approve every purchase instead).',
      )
      return
    }

    setBusy(true)
    setError(null)
    try {
      const nextPaused = overridePaused ?? paused
      await moneyRequest(`/agents/${encodeURIComponent(agent.key)}/grant`, 'PUT', {
        level: mode,
        paused: nextPaused,
        profileId: null,
        walletId: enabled ? walletId || null : null,
        defaultAddressId: enabled ? defaultAddressId || null : null,
        currency,
        // Approve every purchase clears limits so nothing is ever silently blocked before review.
        perOrderCapMinor: isAuto ? perOrderMinor : null,
        monthlyCapMinor: isAuto ? monthlyMinor : null,
        autoApproveUpToMinor: isAuto ? autoMinor : null,
        itemScope: 'exact_items',
        allowedSellers: isAuto ? sellerList : [],
        allowedSellerDomains: isAuto ? domainList : [],
        allowedRecipients: isAuto ? allowedAddressIds : [],
        assignmentScope: agent.grant.assignmentScope ?? null,
        expiresAt: agent.grant.expiresAt ?? null,
        canSell: false,
        canCollect: false,
        canRefund: false,
        canHireService: false,
        canTransfer: false,
      })
      setPaused(nextPaused)
      onChanged(
        overridePaused !== undefined
          ? overridePaused
            ? `Paused ${agent.name}.`
            : `Resumed ${agent.name}.`
          : `Saved purchasing permissions for ${agent.name}.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save purchasing permissions.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {!embedded && (
        <a
          className="sky-m-back"
          href={moneyHref('agents')}
          onClick={(e) => inPlace(e, () => navigate(moneyHref('agents')))}
        >
          <BackIcon /> Agents
        </a>
      )}

      <div className="sky-m-detail-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span
            className="sky-m-row-icon"
            data-tone="mint"
            style={{ width: 46, height: 46, fontSize: 18, borderRadius: 14 }}
          >
            {agent.name.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <h1>{agent.name}</h1>
            <div className="sky-m-detail-sub">{agent.role}</div>
          </div>
        </div>
        <div className="sky-m-head-actions">
          <Button
            variant={paused ? 'primary' : 'danger-quiet'}
            size="compact-sm"
            disabled={busy}
            onClick={() => void save(!paused)}
          >
            {paused ? 'Resume agent' : 'Pause agent'}
          </Button>
        </div>
      </div>

      {error && (
        <div className="sky-m-error" role="alert">
          {error}
        </div>
      )}

      <section className="sky-m-section">
        <span className="sky-m-section-label">Approval Policy</span>
        <div className="sky-m-mode-grid">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className="sky-m-mode-card"
              data-active={mode === m.id}
              onClick={() => setMode(m.id)}
            >
              <strong>{m.title}</strong>
              <span>{m.desc}</span>
            </button>
          ))}
        </div>
      </section>

      {enabled ? (
        <>
          <section className="sky-m-section">
            <span className="sky-m-section-label">{isAuto ? 'Auto-Buy Rules' : 'Approval Defaults'}</span>
            {isAuto ? (
              <>
                <div className="sky-m-form-grid sky-m-form-grid-2">
                  <div className="sky-m-field">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                      <label htmlFor="ag-wallet">Payment method</label>
                      <a
                        className="sky-m-link"
                        style={{ fontSize: 13 }}
                        href={moneyHref('methods')}
                        onClick={(e) => inPlace(e, () => navigate(moneyHref('methods')))}
                      >
                        Manage methods
                      </a>
                    </div>
                    <select id="ag-wallet" value={walletId} onChange={(e) => setWalletId(e.target.value)}>
                      <option value="">
                        {connectedWallets.length > 0 ? 'Choose a payment method…' : 'Connect Privacy.com first'}
                      </option>
                      {connectedWallets.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.label} ({w.maskedIdentity})
                        </option>
                      ))}
                    </select>
                    <small>Required for automatic buying — Sky issues a single-use virtual card per purchase.</small>
                  </div>

                  <div className="sky-m-field">
                    <label htmlFor="ag-auto">Auto-approve up to ({currency})</label>
                    <input
                      id="ag-auto"
                      placeholder="e.g. 50 (or blank for monthly budget)"
                      value={autoUpTo}
                      onChange={(e) => setAutoUpTo(e.target.value)}
                    />
                    <small>Purchases above this amount ask for your approval instead of buying automatically.</small>
                  </div>
                </div>

                <div className="sky-m-form-grid sky-m-form-grid-2">
                  <div className="sky-m-field">
                    <label htmlFor="ag-month">Monthly auto-buy budget (optional)</label>
                    <input
                      id="ag-month"
                      placeholder="No monthly limit"
                      value={monthly}
                      onChange={(e) => setMonthly(e.target.value)}
                    />
                    <small>Once exceeded, further purchases ask for your approval instead of blocking.</small>
                  </div>

                  <div className="sky-m-field">
                    <label htmlFor="ag-sellers">Auto-buy stores (optional)</label>
                    <input
                      id="ag-sellers"
                      value={sellers}
                      placeholder="Any store"
                      onChange={(e) => setSellers(e.target.value)}
                    />
                    <small>Comma-separated store names. Purchases from other stores ask for your approval.</small>
                  </div>
                </div>

                <div className="sky-m-field" style={{ marginTop: 18 }}>
                  <label htmlFor="ag-seller-domains">Approved store domains</label>
                  <input
                    id="ag-seller-domains"
                    value={sellerDomains}
                    placeholder="e.g. store.example.com"
                    onChange={(e) => setSellerDomains(e.target.value)}
                  />
                  <small>
                    Comma-separated HTTPS domains required for live automatic checkout. Purchases on other domains ask
                    for your approval.
                  </small>
                </div>

                <div className="sky-m-form-grid sky-m-form-grid-2">
                  <div className="sky-m-field">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                      <label htmlFor="ag-default-addr">Default shipping address (optional)</label>
                      <a
                        className="sky-m-link"
                        style={{ fontSize: 13 }}
                        href={moneyHref('methods')}
                        onClick={(e) => inPlace(e, () => navigate(moneyHref('methods')))}
                      >
                        Manage addresses
                      </a>
                    </div>
                    <select
                      id="ag-default-addr"
                      value={defaultAddressId}
                      onChange={(e) => setDefaultAddressId(e.target.value)}
                    >
                      <option value="">No default address</option>
                      {workspace.deliveryAddresses.map((addr) => (
                        <option key={addr.id} value={addr.id}>
                          {addr.personName} · {addr.label}
                        </option>
                      ))}
                    </select>
                    <small>
                      {agent.name} can read this address and phone number to calculate shipping and tax at checkout.
                    </small>
                  </div>

                  <div className="sky-m-field">
                    <label htmlFor="ag-order">Hard block above (optional)</label>
                    <input
                      id="ag-order"
                      placeholder="Never block — always ask"
                      value={perOrder}
                      onChange={(e) => setPerOrder(e.target.value)}
                    />
                    <small>
                      Optional ceiling to reject requests outright instead of asking. Leave blank to review everything
                      outside your auto-buy rules.
                    </small>
                  </div>
                </div>

                {workspace.deliveryAddresses.length > 0 && (
                  <div className="sky-m-field" style={{ marginTop: 18 }}>
                    <label>Auto-buy shipping addresses (optional)</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
                      {workspace.deliveryAddresses.map((addr) => {
                        const checked = allowedAddressIds.includes(addr.id)
                        return (
                          <label
                            key={addr.id}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 8,
                              padding: '8px 13px',
                              borderRadius: 10,
                              border: `1px solid ${checked ? 'var(--sky-action-primary)' : 'var(--sky-border-soft)'}`,
                              background: checked
                                ? 'color-mix(in srgb, var(--sky-action-primary) 7%, var(--sky-bg))'
                                : 'var(--sky-bg)',
                              fontSize: 14.5,
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleAddress(addr.id)}
                              style={{ width: 16, height: 16 }}
                            />
                            <span>
                              {addr.personName} · {addr.label}
                            </span>
                          </label>
                        )
                      })}
                    </div>
                    <small>
                      Leave all unchecked to allow any saved address for auto-buy. Other destinations ask for your
                      approval.
                    </small>
                  </div>
                )}
              </>
            ) : (
              <div className="sky-m-form-grid sky-m-form-grid-2">
                <div className="sky-m-field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <label htmlFor="ag-wallet">Default payment method (optional)</label>
                    <a
                      className="sky-m-link"
                      style={{ fontSize: 13 }}
                      href={moneyHref('methods')}
                      onClick={(e) => inPlace(e, () => navigate(moneyHref('methods')))}
                    >
                      Manage methods
                    </a>
                  </div>
                  <select id="ag-wallet" value={walletId} onChange={(e) => setWalletId(e.target.value)}>
                    <option value="">Choose when approving</option>
                    {connectedWallets.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.label} ({w.maskedIdentity})
                      </option>
                    ))}
                  </select>
                  <small>Pre-selected when you review a purchase, or leave blank to pick each time.</small>
                </div>

                <div className="sky-m-field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <label htmlFor="ag-default-addr">Default shipping address (optional)</label>
                    <a
                      className="sky-m-link"
                      style={{ fontSize: 13 }}
                      href={moneyHref('methods')}
                      onClick={(e) => inPlace(e, () => navigate(moneyHref('methods')))}
                    >
                      Manage addresses
                    </a>
                  </div>
                  <select
                    id="ag-default-addr"
                    value={defaultAddressId}
                    onChange={(e) => setDefaultAddressId(e.target.value)}
                  >
                    <option value="">No default address</option>
                    {workspace.deliveryAddresses.map((addr) => (
                      <option key={addr.id} value={addr.id}>
                        {addr.personName} · {addr.label}
                      </option>
                    ))}
                  </select>
                  <small>
                    {agent.name} can read this address and phone number to calculate shipping and tax before you approve
                    payment.
                  </small>
                </div>
              </div>
            )}
          </section>

          <section className="sky-m-block sky-m-block-pad">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 16,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <div className="sky-m-block-title">What {agent.name} can do</div>
                <p style={{ marginTop: 4, fontSize: 15, color: 'var(--sky-text-2)' }}>
                  {isAuto
                    ? autoUpTo.trim()
                      ? `Purchases up to $${autoUpTo.trim()}${sellerList.length ? ` at ${sellerList.join(', ')}` : ''} buy automatically; anything outside your rules asks for your approval${perOrder.trim() ? ` (requests over $${perOrder.trim()} are blocked)` : ''}.`
                      : monthly.trim()
                        ? `Purchases within $${monthly.trim()}/month${sellerList.length ? ` at ${sellerList.join(', ')}` : ''} buy automatically; anything outside your rules asks for your approval.`
                        : 'Set an auto-approve per-order limit or monthly budget above, or switch to Approve every purchase.'
                    : `Every purchase from ${agent.name} asks for your approval in Needs You and Money. Nothing is ever charged automatically or blocked by spend caps.`}
                </p>
              </div>
              <Button variant="primary" size="compact-md" loading={busy} onClick={() => void save()}>
                Save permissions
              </Button>
            </div>
          </section>
        </>
      ) : (
        <section className="sky-m-block sky-m-block-pad">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 16,
              flexWrap: 'wrap',
            }}
          >
            <p style={{ fontSize: 15.5, color: 'var(--sky-text-2)' }}>
              {agent.name} has no access to Money or purchasing.
            </p>
            <Button variant="primary" size="compact-md" loading={busy} onClick={() => void save()}>
              Save permissions
            </Button>
          </div>
        </section>
      )}
    </>
  )
}
