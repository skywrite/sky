import { useState } from 'react'
import { inPlace } from '../shell/inPlace.ts'
import { formatMoney } from './format.ts'
import { ChevronIcon } from './MoneyIcons.tsx'
import { moneyRequest } from './request.ts'
import { moneyHref } from './routes.ts'
import type { MoneyWorkspace, WorkspaceAgent } from './types.ts'

const TONES = ['blue', 'mint', 'violet'] as const

function plainSummary(a: WorkspaceAgent, workspace: MoneyWorkspace, hideAmounts: boolean): string {
  const walletId = a.grant.walletId ?? a.authority.walletId
  const wallet = walletId ? workspace.wallets.find((w) => w.id === walletId) : undefined
  if (a.grant.paused) return 'Paused — cannot request or complete purchases'
  if (a.grant.level === 'off') return 'Off — no purchasing access'
  if (a.grant.level === 'propose' || a.grant.level === 'execute_review') {
    return `Approve every purchase${wallet ? ` · ${wallet.label}` : ''}`
  }
  const domainParts = a.grant.allowedSellerDomains ?? []
  const storeLabels = [...a.grant.allowedSellers, ...domainParts]
  const stores = storeLabels.length > 0 ? ` · ${storeLabels.join(', ')}` : ''
  if (a.grant.autoApproveUpToMinor !== null) {
    const autoCap = formatMoney(a.grant.autoApproveUpToMinor, a.grant.currency, { hide: hideAmounts })
    return `Auto-buys up to ${autoCap}${wallet ? ` · ${wallet.label}` : ''}${stores}`
  }
  if (a.grant.monthlyCapMinor !== null) {
    const capText = formatMoney(a.grant.monthlyCapMinor, a.grant.currency, { hide: hideAmounts })
    return `Auto-buys within ${capText}/mo${wallet ? ` · ${wallet.label}` : ''}${stores}`
  }
  return `Buy automatically${wallet ? ` · ${wallet.label}` : ''}${stores}`
}

export function AgentsView({
  workspace,
  hideAmounts,
  navigate,
  onChanged,
}: {
  workspace: MoneyWorkspace
  hideAmounts: boolean
  navigate: (to: string) => void
  onChanged: (message: string) => void
}) {
  const [toggling, setToggling] = useState<string | null>(null)

  const autoCount = workspace.agents.filter((a) => !a.grant.paused && a.grant.level === 'buy_within_limits').length
  const approveCount = workspace.agents.filter(
    (a) => !a.grant.paused && (a.grant.level === 'execute_review' || a.grant.level === 'propose'),
  ).length

  const quickToggle = async (a: WorkspaceAgent) => {
    setToggling(a.key)
    try {
      if (a.grant.level === 'off') {
        const defaultWallet = workspace.wallets.find((w) => w.connectionStatus === 'connected' && !w.pausedLocally)
        const defaultAddr = workspace.deliveryAddresses.find((addr) => addr.preferred) ?? workspace.deliveryAddresses[0]
        await moneyRequest(`/agents/${encodeURIComponent(a.key)}/grant`, 'PUT', {
          level: 'execute_review',
          paused: false,
          profileId: null,
          walletId: a.grant.walletId ?? defaultWallet?.id ?? null,
          defaultAddressId: a.grant.defaultAddressId ?? defaultAddr?.id ?? null,
          currency: a.grant.currency ?? 'USD',
          perOrderCapMinor: null,
          monthlyCapMinor: null,
          autoApproveUpToMinor: null,
          itemScope: 'exact_items',
          allowedSellers: [],
          allowedSellerDomains: [],
          allowedRecipients: [],
          assignmentScope: a.grant.assignmentScope ?? null,
          expiresAt: a.grant.expiresAt ?? null,
          canSell: false,
          canCollect: false,
          canRefund: false,
          canHireService: false,
          canTransfer: false,
        })
        onChanged(`${a.name} enabled — every purchase asks for your approval.`)
      } else {
        await moneyRequest(`/agents/${encodeURIComponent(a.key)}/pause`, 'POST', {
          paused: !a.grant.paused,
        })
        onChanged(a.grant.paused ? `Resumed ${a.name}.` : `Paused ${a.name}.`)
      }
    } catch (err) {
      onChanged(err instanceof Error ? err.message : 'Could not update agent.')
    } finally {
      setToggling(null)
    }
  }

  return (
    <>
      <p className="sky-m-glance">
        {workspace.agents.length > 0 ? (
          autoCount > 0 || approveCount > 0 ? (
            <>
              {approveCount > 0 && (
                <>
                  <strong>
                    {approveCount} {approveCount === 1 ? 'agent asks' : 'agents ask'}
                  </strong>{' '}
                  before every purchase
                  {autoCount > 0 ? ', and ' : '.'}
                </>
              )}
              {autoCount > 0 && (
                <>
                  <strong>
                    {autoCount} {autoCount === 1 ? 'agent buys' : 'agents buy'} automatically
                  </strong>{' '}
                  within your rules.
                </>
              )}
            </>
          ) : (
            <>No agents can purchase yet. Turn one on below to require approval or set automatic rules.</>
          )
        ) : (
          <>Create an agent under Agents to grant purchasing permissions.</>
        )}
      </p>

      <section className="sky-m-section" style={{ marginTop: 32 }}>
        <div className="sky-m-section-head">
          <span className="sky-m-section-label">Agent Spending</span>
        </div>

        {workspace.agents.length > 0 ? (
          <div className="sky-m-list">
            {workspace.agents.map((a, idx) => {
              const rem = a.authority.effectiveRemainingMinor
              const href = moneyHref('agents', a.key)
              const active = !a.grant.paused && a.grant.level !== 'off'
              return (
                <a
                  key={a.key}
                  className="sky-m-row"
                  data-clickable="true"
                  href={href}
                  onClick={(e) => inPlace(e, () => navigate(href))}
                >
                  <span className="sky-m-row-icon" data-tone={TONES[idx % TONES.length]}>
                    {a.name.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="sky-m-row-copy">
                    <div className="sky-m-row-title">{a.name}</div>
                    <div className="sky-m-row-sub">{plainSummary(a, workspace, hideAmounts)}</div>
                  </div>
                  <div className="sky-m-row-val sky-m-row-val-inline">
                    {active && rem !== null ? (
                      <div style={{ textAlign: 'right' }}>
                        <div className="sky-m-amount">
                          {formatMoney(rem, a.authority.currency, { hide: hideAmounts })} left
                        </div>
                        <div className="sky-m-status">
                          {a.heldMinor > 0
                            ? `${formatMoney(a.heldMinor, a.authority.currency, { hide: hideAmounts })} held`
                            : `${formatMoney(a.spentMinor, a.authority.currency, { hide: hideAmounts })} spent`}
                        </div>
                      </div>
                    ) : (
                      <span className="sky-m-status">
                        {a.grant.paused
                          ? 'Paused'
                          : a.grant.level === 'off'
                            ? 'Off'
                            : a.grant.level === 'buy_within_limits'
                              ? 'Auto-buy'
                              : 'Approve all'}
                      </span>
                    )}
                    <button
                      type="button"
                      className="sky-m-toggle"
                      role="switch"
                      aria-label={`Toggle ${a.name} purchasing`}
                      aria-checked={active}
                      disabled={toggling === a.key}
                      onClick={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        void quickToggle(a)
                      }}
                    >
                      <span />
                    </button>
                  </div>
                  <ChevronIcon />
                </a>
              )
            })}
          </div>
        ) : (
          <p style={{ padding: '24px 0', color: 'var(--sky-dim)', fontSize: 15.5 }}>
            No agents found yet. Set up an agent first, then grant purchasing permissions here.
          </p>
        )}
      </section>
    </>
  )
}
