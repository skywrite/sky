import { Button } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { PrivateDeliveryAddress, PurchaseOrder } from '#lib/money/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { ActivityView } from './ActivityView.tsx'
import { AddressSheet } from './AddressSheet.tsx'
import { AgentDetailView } from './AgentDetailView.tsx'
import { AgentsView } from './AgentsView.tsx'
import { ConnectMethodSheet } from './ConnectMethodSheet.tsx'
import { MethodsView } from './MethodsView.tsx'
import { EyeIcon, EyeOffIcon } from './MoneyIcons.tsx'
import { PurchaseDetailView } from './PurchaseDetailView.tsx'
import { moneyRequest, useHideAmounts } from './request.ts'
import { ReviewPurchaseSheet } from './ReviewPurchaseSheet.tsx'
import { MONEY_SECTION_TITLES, MONEY_TABS, type MoneyRoute, type MoneyTab, normalizeMoneyPath } from './routes.ts'
import type { MoneyWorkspace } from './types.ts'
import './MoneyMain.css'

export function MoneyMain({ route, navigate }: { route: MoneyRoute; navigate: (to: string) => void }) {
  const [workspace, setWorkspace] = useState<MoneyWorkspace | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hideAmounts, toggleHideAmounts] = useHideAmounts()
  const [reviewOrder, setReviewOrder] = useState<PurchaseOrder | null>(null)
  const [connectOpen, setConnectOpen] = useState(false)
  const [addressSheet, setAddressSheet] = useState<{ opened: boolean; editing: PrivateDeliveryAddress | null }>({
    opened: false,
    editing: null,
  })
  const [pauseBusy, setPauseBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3600)
    return () => window.clearTimeout(timer)
  }, [toast])

  // Keep retired URLs working by normalizing them in place.
  useEffect(() => {
    const normalized = normalizeMoneyPath(window.location.pathname)
    if (normalized && normalized !== window.location.pathname) {
      window.history.replaceState(null, '', normalized)
    }
  }, [route.section, route.id])

  const load = useCallback(async () => {
    try {
      const data = await moneyRequest<MoneyWorkspace>('/workspace')
      setWorkspace(data)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load Money.')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, route.section, route.id])

  // Browser tab title reflects the exact screen or open record.
  useEffect(() => {
    let title = MONEY_SECTION_TITLES[route.section]
    if (workspace) {
      if (route.section === 'purchases') {
        const ord = workspace.orders.find((o) => o.id === route.id)
        if (ord) title = ord.item.product
      } else if (route.section === 'agents' && route.id) {
        const ag = workspace.agents.find((a) => a.key === route.id)
        if (ag) title = ag.name
      }
    }
    document.title = `sky · ${title}`
  }, [route.section, route.id, workspace])

  const toggleGlobalPause = async () => {
    if (!workspace) return
    setPauseBusy(true)
    try {
      const next = !workspace.globalPaused
      await moneyRequest('/settings/pause-all', {
        method: 'POST',
        body: JSON.stringify({ paused: next }),
      })
      await load()
      showToast(next ? 'All agent spending paused.' : 'Agent spending resumed.')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not toggle pause.')
    } finally {
      setPauseBusy(false)
    }
  }

  const refreshWithToast = async (message: string) => {
    await load()
    showToast(message)
  }

  const isDetail = route.section === 'purchases' || (route.section === 'agents' && route.id !== null)

  const activeTab: MoneyTab =
    route.section === 'methods' ? 'methods' : route.section === 'agents' ? 'agents' : 'activity'
  const activeAgentCount = workspace?.agents.filter((a) => !a.grant.paused && a.grant.level !== 'off').length ?? 0
  const connectedMethodCount = workspace?.wallets.filter((w) => w.connectionStatus === 'connected').length ?? 0

  return (
    <div className="sky-main sky-money">
      <div className="sky-scroll">
        <div className="sky-money-col">
          {!isDetail && (
            <>
              <header className="sky-m-head">
                <h1>Money</h1>
                <div className="sky-m-head-actions">
                  <button
                    type="button"
                    className="sky-m-icon-btn"
                    data-active={hideAmounts}
                    aria-label={hideAmounts ? 'Show amounts' : 'Hide amounts'}
                    title={hideAmounts ? 'Show amounts' : 'Hide amounts'}
                    onClick={() => toggleHideAmounts()}
                  >
                    {hideAmounts ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                  {workspace && (
                    <Button
                      variant="primary-quiet"
                      size="compact-sm"
                      loading={pauseBusy}
                      onClick={() => void toggleGlobalPause()}
                    >
                      {workspace.globalPaused ? 'Resume agents' : 'Pause agents'}
                    </Button>
                  )}
                </div>
              </header>

              <nav className="sky-m-tabs" aria-label="Money sections">
                {MONEY_TABS.map((tab) => {
                  const count =
                    tab.id === 'activity'
                      ? workspace?.needsCount
                      : tab.id === 'methods'
                        ? connectedMethodCount
                        : activeAgentCount
                  return (
                    <a
                      key={tab.id}
                      href={tab.href}
                      aria-current={activeTab === tab.id ? 'page' : undefined}
                      onClick={(e) => inPlace(e, () => navigate(tab.href))}
                    >
                      <span>{tab.label}</span>
                      {count !== undefined && count > 0 && <span className="sky-m-tab-n">{count}</span>}
                    </a>
                  )
                })}
              </nav>

              {workspace?.globalPaused && (
                <section className="sky-m-block sky-m-block-pad" data-tone="danger">
                  <div className="sky-m-block-head" style={{ paddingBottom: 4 }}>
                    <div className="sky-m-block-title">Agent spending is paused</div>
                    <Button
                      variant="secondary"
                      size="compact-sm"
                      loading={pauseBusy}
                      onClick={() => void toggleGlobalPause()}
                    >
                      Resume
                    </Button>
                  </div>
                  <p style={{ fontSize: 15, color: 'var(--sky-text-2)' }}>
                    No agent can start a new purchase while paused. Orders already placed continue to be tracked.
                  </p>
                </section>
              )}
            </>
          )}

          {error && (
            <div className="sky-m-error" role="alert">
              {error}{' '}
              <Button variant="secondary" size="compact-sm" onClick={() => void load()}>
                Retry
              </Button>
            </div>
          )}

          {!workspace && !error && <p style={{ marginTop: 24, color: 'var(--sky-dim)' }}>Loading Money…</p>}

          {workspace && route.section === 'activity' && (
            <ActivityView
              workspace={workspace}
              hideAmounts={hideAmounts}
              navigate={navigate}
              onOpenReview={(ord) => setReviewOrder(ord)}
              onOpenConnect={() => setConnectOpen(true)}
              onOpenAddress={() => setAddressSheet({ opened: true, editing: null })}
            />
          )}

          {workspace && route.section === 'purchases' && (
            <PurchaseDetailView
              order={workspace.orders.find((o) => o.id === route.id)}
              workspace={workspace}
              hideAmounts={hideAmounts}
              navigate={navigate}
              onOpenReview={(ord) => setReviewOrder(ord)}
              onChanged={(msg) => void refreshWithToast(msg)}
            />
          )}

          {workspace && route.section === 'methods' && (
            <MethodsView
              workspace={workspace}
              hideAmounts={hideAmounts}
              onOpenConnect={() => setConnectOpen(true)}
              onOpenAddress={(editing) => setAddressSheet({ opened: true, editing })}
            />
          )}

          {workspace && route.section === 'agents' && route.id === null && (
            <AgentsView
              workspace={workspace}
              hideAmounts={hideAmounts}
              navigate={navigate}
              onChanged={(msg) => void refreshWithToast(msg)}
            />
          )}

          {workspace && route.section === 'agents' && route.id !== null && (
            <AgentDetailView
              agent={workspace.agents.find((a) => a.key === route.id)}
              workspace={workspace}
              hideAmounts={hideAmounts}
              navigate={navigate}
              onChanged={(msg) => void refreshWithToast(msg)}
            />
          )}
        </div>
      </div>

      {workspace && (
        <>
          <ReviewPurchaseSheet
            order={reviewOrder}
            wallets={workspace.wallets}
            addresses={workspace.deliveryAddresses}
            hideAmounts={hideAmounts}
            onClose={() => setReviewOrder(null)}
            onAddAddress={() => setAddressSheet({ opened: true, editing: null })}
            onCompleted={(_updated, msg) => {
              setReviewOrder(null)
              void refreshWithToast(msg)
            }}
          />

          <ConnectMethodSheet
            opened={connectOpen}
            connected={workspace.privacyConnected}
            onClose={() => setConnectOpen(false)}
            onConnected={(msg) => void refreshWithToast(msg)}
          />

          <AddressSheet
            opened={addressSheet.opened}
            editing={addressSheet.editing}
            onClose={() => setAddressSheet({ opened: false, editing: null })}
            onSaved={(addr) => void refreshWithToast(`Saved shipping address ${addr.personName} · ${addr.label}.`)}
            onDeleted={(addr) => void refreshWithToast(`Removed shipping address ${addr.personName} · ${addr.label}.`)}
          />
        </>
      )}

      {toast && (
        <div className="sky-m-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
