import { createHash, randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import { agentCards } from './agentCards.ts'
import {
  defaultGrant,
  evaluateAgentPurchase,
  orderNeedsOwnerDecision,
  resolveEffectiveAuthority,
  runObserveOnlySimulation,
  sampleObserveOnlyProposals,
} from './budget.ts'
import { executeVirtualBrowserCheckout, type CheckoutExecutor } from './checkoutBrowser.ts'
import { allocateReadableId, formatMinor } from './format.ts'
import {
  simulateCardIssuance,
  simulateMerchantLookup,
  simulateMerchantSubmission,
  type IssuedCardResult,
  type PrivacyConnectionHost,
  type PrivacyFundingSource,
} from './providers.ts'
import {
  emptyMoneyState,
  type AccountOwner,
  type AgentMoneyGrant,
  type BillingProfile,
  type CommitmentGroup,
  type CommitmentRecord,
  type EffectiveAuthority,
  type MinorAmount,
  type MoneyState,
  type ObserveOnlyPolicy,
  type ObserveOnlyProposal,
  type ObserveOnlyReport,
  type OwnedItem,
  type PaymentDirection,
  type PaymentRecord,
  type PrivateDeliveryAddress,
  type ProjectAllocation,
  type PurchaseOrder,
  type PurchasingProfile,
  type SaleListing,
  type SaleOrder,
  type SalePayout,
  type SellerProfile,
  type WalletRecord,
} from './types.ts'
import { extractGrantAllowedDomains } from './urlGuard.ts'

export class MoneyError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 502 = 409,
    readonly code?: string,
  ) {
    super(message)
  }
}

export interface MoneyStoreOptions {
  /** Private owner data directory (`DIR_USER_DATA/money`). Kept outside the shared notebook. */
  dataDir: string
  privacy?: PrivacyConnectionHost
  /** Virtual browser checkout executor for live orders with a checkout URL (defaults to Playwright + Xvfb). */
  checkout?: CheckoutExecutor
  now?: () => string
}

function hashBody(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24)
}

function dedupeKey(provider: string, account: string, eventId: string): string {
  return `${provider.toLowerCase()}:${account.toLowerCase()}:${eventId}`
}

/** Format a private address snapshot retained with an order. */
function addressSnapshotOf(addr: PrivateDeliveryAddress): string {
  return [
    addr.recipientLine,
    addr.line1,
    addr.line2,
    [addr.locality, addr.region, addr.postalCode].filter(Boolean).join(', '),
    addr.country,
  ]
    .filter(Boolean)
    .join('\n')
}

export function createMoneyStore(options: MoneyStoreOptions) {
  const stateFile = path.join(options.dataDir, 'state.json')
  const lockKey = path.join(options.dataDir, '.lock')
  const nowIso = () => options.now?.() ?? instantNow()

  async function loadUnlocked(): Promise<MoneyState> {
    const saved = await readJson<MoneyState>(stateFile)
    if (!saved) return emptyMoneyState()
    return {
      ...emptyMoneyState(),
      ...saved,
      requestKeys: saved.requestKeys ?? {},
      processedEvents: saved.processedEvents ?? {},
    }
  }

  async function saveUnlocked(state: MoneyState): Promise<void> {
    await writeJson(stateFile, state, 2)
  }

  async function read<T>(fn: (state: MoneyState) => T | Promise<T>): Promise<T> {
    return fn(await loadUnlocked())
  }

  async function mutate<T>(fn: (state: MoneyState) => T | Promise<T>): Promise<T> {
    return withProcessLock(lockKey, async () => {
      const state = await loadUnlocked()
      const result = await fn(state)
      await saveUnlocked(state)
      return result
    })
  }

  function idempotencyCheck<T>(state: MoneyState, scope: string, requestId: string, body: unknown): T | null {
    const key = `${scope}:${requestId}`
    const existing = state.requestKeys[key]
    if (!existing) return null
    const hash = hashBody(body)
    if (existing.bodyHash !== hash) {
      throw new MoneyError('This request ID was already used with different details.', 409, 'request_id_conflict')
    }
    return existing.result as T
  }

  function recordIdempotency(state: MoneyState, scope: string, requestId: string, body: unknown, result: unknown) {
    const key = `${scope}:${requestId}`
    state.requestKeys[key] = {
      scope,
      bodyHash: hashBody(body),
      result,
      createdAt: nowIso(),
    }
    const keys = Object.keys(state.requestKeys)
    if (keys.length > 500) {
      for (const old of keys.slice(0, keys.length - 500)) delete state.requestKeys[old]
    }
  }

  // ── Derived Commitments (auto-merged with manual commitments) ─────────

  function allCommitments(state: MoneyState): CommitmentRecord[] {
    const derived: CommitmentRecord[] = []
    for (const order of state.orders) {
      if (order.reservation.active) {
        derived.push({
          id: `derived:hold:${order.id}`,
          owner: order.owner,
          group: 'i_owe',
          kind: 'purchase_hold',
          title: `${order.item.product} · awaiting confirmation`,
          counterparty: order.item.seller,
          personSlug: order.delivery.recipientPersonSlug,
          agentKey: order.source.agentKey,
          status: order.state === 'unconfirmed' ? 'awaiting_verification' : 'open',
          totalMinor: order.reservation.amountMinor,
          settledMinor: 0,
          remainingMinor: order.reservation.amountMinor,
          currency: order.reservation.currency,
          evidenceSummary:
            order.state === 'unconfirmed'
              ? 'Budget held while Sky verifies whether the store accepted the order.'
              : 'Budget reserved pending confirmation.',
          linkedHref: `/money/purchases/${encodeURIComponent(order.id)}`,
          linkedRecordId: order.id,
          derived: true,
          createdAt: order.reservation.reservedAt ?? order.createdAt,
          updatedAt: order.updatedAt,
        })
      }
      if (
        order.returns.expectedRefundMinor !== undefined &&
        order.returns.expectedRefundMinor > order.returns.receivedRefundMinor &&
        order.returns.status !== 'none'
      ) {
        const remaining = order.returns.expectedRefundMinor - order.returns.receivedRefundMinor
        derived.push({
          id: `derived:refund:${order.id}`,
          owner: order.owner,
          group: 'owed_to_me',
          kind: 'customer_refund',
          title: `Refund for ${order.item.product}`,
          counterparty: order.item.seller,
          agentKey: order.source.agentKey,
          status: order.returns.receivedRefundMinor > 0 ? 'partially_fulfilled' : 'awaiting_verification',
          totalMinor: order.returns.expectedRefundMinor,
          settledMinor: order.returns.receivedRefundMinor,
          remainingMinor: remaining,
          currency: order.pricing.currency,
          dueDate: order.returns.expectedDate,
          evidenceSummary:
            order.returns.receivedRefundMinor > 0
              ? `${formatMinor({ currency: order.pricing.currency, minor: order.returns.receivedRefundMinor })} posted, ${formatMinor({ currency: order.pricing.currency, minor: remaining })} still expected.`
              : `Return ${order.returns.status.replace('_', ' ')} — waiting for credit on original method.`,
          linkedHref: `/money/purchases/${encodeURIComponent(order.id)}`,
          linkedRecordId: order.id,
          derived: true,
          createdAt: order.updatedAt,
          updatedAt: order.updatedAt,
        })
      }
    }
    for (const sale of state.saleOrders) {
      if (
        sale.paymentStatus === 'paid' &&
        (sale.fulfillmentStatus === 'unfulfilled' || sale.fulfillmentStatus === 'packed')
      ) {
        derived.push({
          id: `derived:fulfill:${sale.id}`,
          owner: sale.owner,
          group: 'i_owe',
          kind: 'sale_fulfillment',
          title: `Ship ${sale.listingTitle} (×${sale.quantity})`,
          counterparty: sale.buyerName,
          personSlug: sale.buyerPersonSlug,
          agentKey: sale.agentKey,
          status: 'open',
          dueDate: sale.promisedDispatchDate,
          evidenceSummary: 'Paid order awaiting dispatch confirmation.',
          linkedHref: `/money/sales/${encodeURIComponent(sale.id)}`,
          linkedRecordId: sale.id,
          derived: true,
          createdAt: sale.createdAt,
          updatedAt: sale.updatedAt,
        })
      }
      if (sale.pendingRefund && sale.pendingRefund.status !== 'completed') {
        derived.push({
          id: `derived:salerefund:${sale.id}`,
          owner: sale.owner,
          group: 'i_owe',
          kind: 'customer_refund',
          title: `Customer refund · ${sale.listingTitle}`,
          counterparty: sale.buyerName,
          personSlug: sale.buyerPersonSlug,
          agentKey: sale.agentKey,
          status: sale.pendingRefund.status === 'needs_approval' ? 'open' : 'awaiting_verification',
          totalMinor: sale.pendingRefund.amountMinor,
          settledMinor: 0,
          remainingMinor: sale.pendingRefund.amountMinor,
          currency: sale.currency,
          evidenceSummary: sale.pendingRefund.reason,
          linkedHref: `/money/sales/${encodeURIComponent(sale.id)}`,
          linkedRecordId: sale.id,
          derived: true,
          createdAt: sale.updatedAt,
          updatedAt: sale.updatedAt,
        })
      }
    }
    for (const payment of state.payments) {
      if (
        payment.direction === 'repeat' &&
        payment.repeat &&
        !payment.repeat.paused &&
        payment.status !== 'cancelled'
      ) {
        derived.push({
          id: `derived:repeat:${payment.id}`,
          owner: payment.owner,
          group: 'i_owe',
          kind: 'subscription',
          title: `${payment.purpose} (${payment.repeat.cadence})`,
          counterparty: payment.partyName,
          personSlug: payment.partyPersonSlug,
          agentKey: payment.agentKey,
          status: 'open',
          totalMinor: payment.amount.minor,
          remainingMinor: payment.amount.minor,
          currency: payment.amount.currency,
          estimated: payment.repeat.kind === 'merchant_subscription',
          dueDate: payment.repeat.nextRunDate,
          cancelCutoff: payment.repeat.cancelByDate,
          timezone: payment.repeat.timezone,
          evidenceSummary:
            payment.repeat.kind === 'merchant_subscription'
              ? 'Merchant subscription — charges independently unless confirmed cancelled.'
              : 'Sky scheduled payment — pausing Sky stops future submissions.',
          linkedHref: `/money/payments/${encodeURIComponent(payment.id)}`,
          linkedRecordId: payment.id,
          derived: true,
          createdAt: payment.createdAt,
          updatedAt: payment.updatedAt,
        })
      }
    }
    return [...derived, ...state.commitments]
  }

  // ── Overview & Settings Summaries ─────────────────────────────────────

  async function overview(filter: { owner?: AccountOwner | 'all' } = {}) {
    return read((state) => {
      const matchOwner = (owner: AccountOwner) => !filter.owner || filter.owner === 'all' || owner === filter.owner
      const wallets = state.wallets.filter((w) => matchOwner(w.owner))
      const orders = state.orders.filter((o) => matchOwner(o.owner))
      const payments = state.payments.filter((p) => matchOwner(p.owner))
      const saleOrders = state.saleOrders.filter((s) => matchOwner(s.owner))
      const payouts = state.payouts.filter((p) => matchOwner(p.owner))
      const commitments = allCommitments(state).filter(
        (c) => matchOwner(c.owner) && c.status !== 'resolved' && c.status !== 'cancelled',
      )

      // Never merge currencies or owners blindly — return per-source balances with timestamps.
      const availableSources = wallets
        .filter((w) => w.kind !== 'single_use_card')
        .flatMap((w) =>
          w.balances
            .filter((b) => b.kind === 'available' || b.kind === 'withdrawable')
            .map((b) => ({
              walletId: w.id,
              walletLabel: w.label,
              owner: w.owner,
              provider: w.provider,
              connectionStatus: w.connectionStatus,
              environment: w.environment,
              label: b.label,
              amount: b.amount,
              observedAt: b.observedAt,
              includesHolds: b.includesHolds,
            })),
        )

      const decisions: Array<{
        id: string
        kind: 'order_review' | 'price_change' | 'uncertain_order' | 'sale_refund' | 'payment_approval'
        title: string
        summary: string
        owner: AccountOwner
        amount?: MinorAmount
        href: string
        createdAt: string
      }> = []

      for (const order of orders) {
        if (orderNeedsOwnerDecision(order)) {
          const isPriceChange = order.decision.kind === 'price_change'
          const isUncertain = order.state === 'unconfirmed'
          decisions.push({
            id: `order:${order.id}`,
            kind: isPriceChange ? 'price_change' : isUncertain ? 'uncertain_order' : 'order_review',
            title: isPriceChange
              ? `Review a price change · ${order.item.product}`
              : isUncertain
                ? `Checking order · ${order.item.product}`
                : `Approve purchase · ${order.item.product}`,
            summary:
              order.decision.summary ??
              order.reasonMessage ??
              `${order.item.seller} · ${formatMinor({ currency: order.pricing.currency, minor: order.pricing.totalMinor })}`,
            owner: order.owner,
            amount: { currency: order.pricing.currency, minor: order.pricing.totalMinor },
            href: `/money/purchases/${encodeURIComponent(order.id)}`,
            createdAt: order.updatedAt,
          })
        }
      }

      for (const sale of saleOrders) {
        if (sale.pendingRefund?.status === 'needs_approval') {
          decisions.push({
            id: `salerefund:${sale.id}`,
            kind: 'sale_refund',
            title: `Approve refund · ${sale.listingTitle}`,
            summary: `${sale.buyerName} requested ${formatMinor({ currency: sale.currency, minor: sale.pendingRefund.amountMinor })} — ${sale.pendingRefund.reason}`,
            owner: sale.owner,
            amount: { currency: sale.currency, minor: sale.pendingRefund.amountMinor },
            href: `/money/sales/${encodeURIComponent(sale.id)}`,
            createdAt: sale.updatedAt,
          })
        }
      }

      for (const payment of payments) {
        if (payment.status === 'pending_approval') {
          decisions.push({
            id: `payment:${payment.id}`,
            kind: 'payment_approval',
            title: `Confirm ${payment.direction} · ${payment.partyName}`,
            summary: `${payment.purpose} · ${formatMinor(payment.amount)}`,
            owner: payment.owner,
            amount: payment.amount,
            href: `/money/payments/${encodeURIComponent(payment.id)}`,
            createdAt: payment.updatedAt,
          })
        }
      }

      // Group committed, incoming, and outgoing by currency (never summing across currencies).
      const sumByCurrency = (entries: Array<{ currency: string; minor: number }>) => {
        const totals = new Map<string, number>()
        for (const e of entries) {
          const cur = e.currency.toUpperCase()
          totals.set(cur, (totals.get(cur) ?? 0) + e.minor)
        }
        return [...totals.entries()].map(([currency, minor]) => ({ currency, minor }))
      }

      const committed = sumByCurrency(
        orders
          .filter((o) => o.reservation.active)
          .map((o) => ({ currency: o.reservation.currency, minor: o.reservation.amountMinor })),
      )
      const incoming = sumByCurrency([
        ...payouts.filter((p) => p.status !== 'deposited').map((p) => ({ currency: p.currency, minor: p.netMinor })),
        ...payments
          .filter(
            (p) =>
              (p.direction === 'receive' || p.direction === 'request') &&
              p.status !== 'settled' &&
              p.status !== 'cancelled' &&
              p.status !== 'declined' &&
              p.status !== 'expired',
          )
          .map((p) => ({ currency: p.amount.currency, minor: Math.max(0, p.amount.minor - (p.receivedMinor ?? 0)) })),
      ])
      const outgoing = sumByCurrency([
        ...orders
          .filter((o) => o.state === 'confirmed')
          .map((o) => ({
            currency: o.pricing.currency,
            minor: Math.max(0, o.pricing.totalMinor - o.returns.receivedRefundMinor),
          })),
        ...payments
          .filter((p) => p.direction === 'send' && p.status === 'settled')
          .map((p) => ({ currency: p.amount.currency, minor: p.amount.minor + (p.fee?.minor ?? 0) })),
      ])

      const hasAnyActivity =
        state.wallets.length > 0 ||
        state.orders.length > 0 ||
        state.payments.length > 0 ||
        state.listings.length > 0 ||
        state.saleOrders.length > 0 ||
        state.commitments.length > 0 ||
        state.ownedItems.length > 0

      return {
        globalPaused: state.globalPaused,
        globalPausedAt: state.globalPausedAt,
        hasAnyActivity,
        profileCount: state.purchasingProfiles.length,
        walletCount: wallets.length,
        decisions: decisions.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        availableSources,
        committed,
        incoming,
        outgoing,
        openCommitmentsCount: commitments.length,
        openCommitmentsPreview: commitments.slice(0, 5),
        recentOrders: [...orders].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5),
        recentPayments: [...payments].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5),
        asOf: nowIso(),
      }
    })
  }

  async function settingsSummary() {
    return read((state) => {
      const wallets = state.wallets.filter((w) => w.connectionStatus !== 'disconnected').length
      if (state.globalPaused) {
        return {
          primary: 'Purchasing paused',
          secondary: `${wallets} payment ${wallets === 1 ? 'method' : 'methods'}`,
          paused: true,
        }
      }
      const autoAgents = state.agentGrants.filter((g) => g.level === 'buy_within_limits' && !g.paused).length
      const activeAgents = state.agentGrants.filter((g) => g.level !== 'off' && !g.paused).length
      if (wallets === 0 && state.deliveryAddresses.length === 0 && activeAgents === 0) {
        return {
          primary: 'Not set up',
          secondary: 'Payment methods, shipping & agent rules',
          paused: false,
        }
      }
      const mode =
        autoAgents > 0 ? `${autoAgents} agent${autoAgents === 1 ? '' : 's'} auto-buying` : 'Approve every purchase'
      return {
        primary: `${wallets} ${wallets === 1 ? 'method' : 'methods'} · ${mode}`,
        secondary:
          activeAgents > 0
            ? `${activeAgents} agent${activeAgents === 1 ? '' : 's'} enabled`
            : `${state.deliveryAddresses.length} shipping ${state.deliveryAddresses.length === 1 ? 'address' : 'addresses'}`,
        paused: false,
      }
    })
  }

  // ── Wallets, Profiles, Billing, Private Addresses ─────────────────────

  async function createWallet(input: {
    owner: AccountOwner
    kind: WalletRecord['kind']
    provider: WalletRecord['provider']
    label: string
    maskedIdentity: string
    externalRef?: string
    backingAccountId?: string
    agentKey?: string
    supportedActions?: WalletRecord['supportedActions']
    balances?: WalletRecord['balances']
    restrictions?: string
    environment?: 'live' | 'test'
  }): Promise<WalletRecord> {
    return mutate((state) => {
      const now = nowIso()
      const id = allocateReadableId(
        input.label,
        state.wallets.map((w) => w.id),
        now,
      )
      const isSimulated = input.provider === 'simulated' || input.environment === 'test'
      const record: WalletRecord = {
        id,
        owner: input.owner,
        kind: input.kind,
        provider: input.provider,
        label: input.label.trim(),
        maskedIdentity: input.maskedIdentity.trim() || '••••',
        externalRef: input.externalRef,
        backingAccountId: input.backingAccountId,
        agentKey: input.agentKey,
        connectionStatus: isSimulated ? 'simulated' : 'connected',
        pausedLocally: false,
        providerFreezeStatus: 'none',
        supportedActions: input.supportedActions ?? ['issue_card'],
        balances: input.balances ?? [],
        lastSyncedAt: now,
        restrictions: input.restrictions,
        environment: isSimulated ? 'test' : 'live',
        createdAt: now,
        updatedAt: now,
      }
      state.wallets.push(record)
      return record
    })
  }

  async function syncPrivacySources(sources: PrivacyFundingSource[]): Promise<WalletRecord[]> {
    return mutate((state) => {
      const now = nowIso()
      const updated: WalletRecord[] = []
      if (sources.length === 0) {
        const existing = state.wallets.find((w) => w.provider === 'privacy' && !w.externalRef)
        if (existing) {
          existing.connectionStatus = 'connected'
          existing.lastSyncedAt = now
          existing.updatedAt = now
          updated.push(existing)
        } else if (!state.wallets.some((w) => w.provider === 'privacy' && w.connectionStatus === 'connected')) {
          const id = allocateReadableId(
            'Privacy-Default',
            state.wallets.map((w) => w.id),
            now,
          )
          const record: WalletRecord = {
            id,
            owner: 'personal',
            kind: 'card_issuer',
            provider: 'privacy',
            label: 'Privacy.com (Default Funding)',
            maskedIdentity: 'Single-use USD cards',
            connectionStatus: 'connected',
            pausedLocally: false,
            providerFreezeStatus: 'none',
            supportedActions: ['issue_card'],
            balances: [],
            lastSyncedAt: now,
            restrictions: 'Single-use USD cards with whole-dollar limits.',
            environment: 'live',
            createdAt: now,
            updatedAt: now,
          }
          state.wallets.push(record)
          updated.push(record)
        }
        return updated
      }
      for (const src of sources) {
        const existing = state.wallets.find((w) => w.provider === 'privacy' && w.externalRef === src.token)
        const kind: WalletRecord['kind'] = src.type === 'CARD_DEBIT' ? 'debit' : 'checking'
        if (existing) {
          existing.label = `${src.accountName} (Privacy)`
          existing.maskedIdentity = `•••• ${src.lastFour}`
          existing.connectionStatus = src.state === 'ENABLED' ? 'connected' : 'needs_attention'
          existing.lastSyncedAt = now
          existing.updatedAt = now
          updated.push(existing)
        } else {
          const id = allocateReadableId(
            `Privacy-${src.accountName}`,
            state.wallets.map((w) => w.id),
            now,
          )
          const record: WalletRecord = {
            id,
            owner: 'personal',
            kind,
            provider: 'privacy',
            label: `${src.accountName} (Privacy)`,
            maskedIdentity: `•••• ${src.lastFour}`,
            externalRef: src.token,
            connectionStatus: src.state === 'ENABLED' ? 'connected' : 'needs_attention',
            pausedLocally: false,
            providerFreezeStatus: 'none',
            supportedActions: ['issue_card'],
            balances: [],
            lastSyncedAt: now,
            restrictions: 'Single-use USD cards with whole-dollar limits.',
            environment: 'live',
            createdAt: now,
            updatedAt: now,
          }
          state.wallets.push(record)
          updated.push(record)
        }
      }
      return updated
    })
  }

  async function disconnectPrivacyWallets(): Promise<{ affectedProfiles: string[]; openOrders: number }> {
    return mutate((state) => {
      const now = nowIso()
      const privacyIds = new Set(state.wallets.filter((w) => w.provider === 'privacy').map((w) => w.id))
      for (const w of state.wallets) {
        if (w.provider === 'privacy') {
          w.connectionStatus = 'disconnected'
          w.updatedAt = now
        }
      }
      const affectedProfiles = state.purchasingProfiles
        .filter((p) => p.walletId && privacyIds.has(p.walletId))
        .map((p) => p.name)
      const openOrders = state.orders.filter(
        (o) => o.walletId && privacyIds.has(o.walletId) && (o.state === 'processing' || o.state === 'unconfirmed'),
      ).length
      return { affectedProfiles, openOrders }
    })
  }

  async function toggleWalletPause(id: string, paused: boolean): Promise<WalletRecord> {
    return mutate((state) => {
      const wallet = state.wallets.find((w) => w.id === id)
      if (!wallet) throw new MoneyError('Wallet not found.', 404)
      wallet.pausedLocally = paused
      wallet.providerFreezeStatus = paused ? (wallet.provider === 'simulated' ? 'confirmed' : 'unavailable') : 'none'
      wallet.updatedAt = nowIso()
      return wallet
    })
  }

  async function switchProfileMethod(
    profileId: string,
    newWalletId: string,
  ): Promise<{
    profile: PurchasingProfile
    requotedOrders: number
  }> {
    return mutate((state) => {
      const profile = state.purchasingProfiles.find((p) => p.id === profileId)
      if (!profile) throw new MoneyError('Purchasing profile not found.', 404)
      const wallet = state.wallets.find((w) => w.id === newWalletId)
      if (!wallet) throw new MoneyError('Payment method not found.', 404)
      const now = nowIso()
      profile.walletId = wallet.id
      profile.revision += 1
      profile.updatedAt = now
      // Invalidate open unsubmitted quotes so they requote against the new method, while leaving submitted/unresolved orders untouched.
      let requotedOrders = 0
      for (const order of state.orders) {
        if (order.profileId === profile.id && (order.state === 'quoted' || order.state === 'needs_review')) {
          order.state = 'proposed'
          order.decision.required = true
          order.decision.summary = `Profile payment method changed to ${wallet.label}. Requote before approving.`
          order.revision += 1
          order.updatedAt = now
          requotedOrders++
        }
      }
      return { profile, requotedOrders }
    })
  }

  async function savePurchasingProfile(input: {
    id?: string
    owner: AccountOwner
    name: string
    isDefault?: boolean
    walletId?: string
    billingProfileId?: string
    defaultAddressId?: string
    merchantAccountMode?: PurchasingProfile['merchantAccountMode']
    currency?: string
    monthlyCapMinor: number | null
    timezone?: string
    refundRestoresBudget?: boolean
    allowWholeDollarCeiling?: boolean
    paused?: boolean
    allowedUses?: string[]
  }): Promise<PurchasingProfile> {
    return mutate((state) => {
      const now = nowIso()
      if (input.isDefault) {
        for (const p of state.purchasingProfiles) p.isDefault = false
      }
      if (input.id) {
        const existing = state.purchasingProfiles.find((p) => p.id === input.id)
        if (!existing) throw new MoneyError('Purchasing profile not found.', 404)
        existing.owner = input.owner
        existing.name = input.name.trim()
        existing.isDefault = input.isDefault ?? existing.isDefault
        existing.walletId = input.walletId
        existing.billingProfileId = input.billingProfileId
        existing.defaultAddressId = input.defaultAddressId
        existing.merchantAccountMode = input.merchantAccountMode ?? existing.merchantAccountMode
        existing.currency = (input.currency ?? existing.currency).toUpperCase()
        existing.monthlyCapMinor = input.monthlyCapMinor
        existing.timezone = input.timezone ?? existing.timezone
        existing.refundRestoresBudget = input.refundRestoresBudget ?? existing.refundRestoresBudget
        if (input.allowWholeDollarCeiling !== undefined) {
          existing.allowWholeDollarCeiling = input.allowWholeDollarCeiling
        }
        existing.paused = input.paused ?? existing.paused
        existing.allowedUses = input.allowedUses ?? existing.allowedUses
        existing.revision += 1
        existing.updatedAt = now
        return existing
      }
      const id = allocateReadableId(
        input.name,
        state.purchasingProfiles.map((p) => p.id),
        now,
      )
      const created: PurchasingProfile = {
        id,
        revision: 1,
        owner: input.owner,
        name: input.name.trim(),
        isDefault: input.isDefault ?? state.purchasingProfiles.length === 0,
        walletId: input.walletId,
        billingProfileId: input.billingProfileId,
        defaultAddressId: input.defaultAddressId,
        merchantAccountMode: input.merchantAccountMode ?? 'guest',
        currency: (input.currency ?? 'USD').toUpperCase(),
        monthlyCapMinor: input.monthlyCapMinor,
        timezone: input.timezone ?? 'UTC',
        refundRestoresBudget: input.refundRestoresBudget ?? false,
        allowWholeDollarCeiling: input.allowWholeDollarCeiling ?? true,
        paused: input.paused ?? false,
        allowedUses: input.allowedUses ?? ['one_time_purchase'],
        createdAt: now,
        updatedAt: now,
      }
      state.purchasingProfiles.push(created)
      return created
    })
  }

  async function deletePurchasingProfile(id: string): Promise<void> {
    await mutate((state) => {
      const idx = state.purchasingProfiles.findIndex((p) => p.id === id)
      if (idx < 0) throw new MoneyError('Purchasing profile not found.', 404)
      state.purchasingProfiles.splice(idx, 1)
      for (const grant of state.agentGrants) {
        if (grant.profileId === id) {
          grant.profileId = undefined
          grant.level = grant.level === 'off' ? 'off' : 'propose'
          grant.revision += 1
          grant.updatedAt = nowIso()
        }
      }
    })
  }

  async function saveBillingProfile(input: {
    id?: string
    owner: AccountOwner
    label: string
    entityName: string
    legalName?: string
    billingEmail: string
    taxIdMasked?: string
    billingAddress?: string
    receiptDestination?: string
  }): Promise<BillingProfile> {
    return mutate((state) => {
      const now = nowIso()
      if (input.id) {
        const existing = state.billingProfiles.find((b) => b.id === input.id)
        if (!existing) throw new MoneyError('Billing profile not found.', 404)
        Object.assign(existing, {
          owner: input.owner,
          label: input.label.trim(),
          entityName: input.entityName.trim(),
          legalName: input.legalName?.trim() || undefined,
          billingEmail: input.billingEmail.trim(),
          taxIdMasked: input.taxIdMasked?.trim() || undefined,
          billingAddress: input.billingAddress?.trim() || undefined,
          receiptDestination: input.receiptDestination?.trim() || undefined,
          updatedAt: now,
        })
        return existing
      }
      const id = allocateReadableId(
        input.label,
        state.billingProfiles.map((b) => b.id),
        now,
      )
      const created: BillingProfile = {
        id,
        owner: input.owner,
        label: input.label.trim(),
        entityName: input.entityName.trim(),
        legalName: input.legalName?.trim() || undefined,
        billingEmail: input.billingEmail.trim(),
        taxIdMasked: input.taxIdMasked?.trim() || undefined,
        billingAddress: input.billingAddress?.trim() || undefined,
        receiptDestination: input.receiptDestination?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      }
      state.billingProfiles.push(created)
      return created
    })
  }

  async function deleteBillingProfile(id: string): Promise<void> {
    await mutate((state) => {
      state.billingProfiles = state.billingProfiles.filter((b) => b.id !== id)
      for (const p of state.purchasingProfiles) {
        if (p.billingProfileId === id) p.billingProfileId = undefined
      }
    })
  }

  async function saveDeliveryAddress(input: {
    id?: string
    personSlug: string
    personName: string
    label: string
    recipientLine: string
    line1: string
    line2?: string
    locality: string
    region?: string
    postalCode: string
    country: string
    phone?: string
    deliveryNotes?: string
    preferred?: boolean
  }): Promise<PrivateDeliveryAddress> {
    return mutate((state) => {
      const now = nowIso()
      if (input.preferred) {
        for (const a of state.deliveryAddresses) {
          if (a.personSlug === input.personSlug) a.preferred = false
        }
      }
      if (input.id) {
        const existing = state.deliveryAddresses.find((a) => a.id === input.id)
        if (!existing) throw new MoneyError('Delivery address not found.', 404)
        Object.assign(existing, {
          personSlug: input.personSlug.trim(),
          personName: input.personName.trim(),
          label: input.label.trim(),
          recipientLine: input.recipientLine.trim(),
          line1: input.line1.trim(),
          line2: input.line2?.trim() || undefined,
          locality: input.locality.trim(),
          region: input.region?.trim() || undefined,
          postalCode: input.postalCode.trim(),
          country: input.country.trim(),
          phone: input.phone?.trim() || undefined,
          deliveryNotes: input.deliveryNotes?.trim() || undefined,
          preferred: input.preferred ?? existing.preferred,
          revision: existing.revision + 1,
          updatedAt: now,
        })
        // Invalidate open quotes referencing the old address revision so the buyer reviews the updated label.
        for (const order of state.orders) {
          if (
            order.delivery.addressId === existing.id &&
            (order.state === 'quoted' || order.state === 'needs_review')
          ) {
            order.state = 'needs_review'
            order.decision.required = true
            order.decision.summary = `${existing.personName} → ${existing.label} changed after this quote. Review the updated delivery label before buying.`
            order.delivery.addressRevision = existing.revision
            order.delivery.addressSnapshot = addressSnapshotOf(existing)
            order.revision += 1
            order.updatedAt = now
          }
        }
        return existing
      }
      const id = allocateReadableId(
        `${input.personName}-${input.label}`,
        [
          ...state.deliveryAddresses.map((a) => a.id),
          // A deleted selection must stay unavailable even if its label is reused within the same second.
          ...state.agentGrants.flatMap((g) => (g.defaultAddressId ? [g.defaultAddressId] : [])),
        ],
        now,
      )
      const created: PrivateDeliveryAddress = {
        id,
        personSlug: input.personSlug.trim(),
        personName: input.personName.trim(),
        label: input.label.trim(),
        recipientLine: input.recipientLine.trim(),
        line1: input.line1.trim(),
        line2: input.line2?.trim() || undefined,
        locality: input.locality.trim(),
        region: input.region?.trim() || undefined,
        postalCode: input.postalCode.trim(),
        country: input.country.trim(),
        phone: input.phone?.trim() || undefined,
        deliveryNotes: input.deliveryNotes?.trim() || undefined,
        preferred: input.preferred ?? !state.deliveryAddresses.some((a) => a.personSlug === input.personSlug),
        revision: 1,
        createdAt: now,
        updatedAt: now,
      }
      state.deliveryAddresses.push(created)
      return created
    })
  }

  async function deleteDeliveryAddress(id: string): Promise<void> {
    await mutate((state) => {
      state.deliveryAddresses = state.deliveryAddresses.filter((a) => a.id !== id)
      for (const p of state.purchasingProfiles) {
        if (p.defaultAddressId === id) p.defaultAddressId = undefined
      }
    })
  }

  async function saveSellerProfile(input: {
    id?: string
    owner: AccountOwner
    displayName: string
    supportContact: string
    collectionWalletId?: string
    payoutWalletId?: string
    payoutDestinationLabel?: string
    currency?: string
    returnPolicy: string
    fulfillmentResponsibility?: 'seller' | 'marketplace'
    approvedChannels?: string[]
  }): Promise<SellerProfile> {
    return mutate((state) => {
      const now = nowIso()
      if (input.id) {
        const existing = state.sellerProfiles.find((s) => s.id === input.id)
        if (!existing) throw new MoneyError('Seller profile not found.', 404)
        Object.assign(existing, {
          owner: input.owner,
          displayName: input.displayName.trim(),
          supportContact: input.supportContact.trim(),
          collectionWalletId: input.collectionWalletId,
          payoutWalletId: input.payoutWalletId,
          payoutDestinationLabel: input.payoutDestinationLabel?.trim() || undefined,
          currency: (input.currency ?? existing.currency).toUpperCase(),
          returnPolicy: input.returnPolicy.trim(),
          fulfillmentResponsibility: input.fulfillmentResponsibility ?? existing.fulfillmentResponsibility,
          approvedChannels: input.approvedChannels ?? existing.approvedChannels,
          updatedAt: now,
        })
        return existing
      }
      const id = allocateReadableId(
        input.displayName,
        state.sellerProfiles.map((s) => s.id),
        now,
      )
      const created: SellerProfile = {
        id,
        owner: input.owner,
        displayName: input.displayName.trim(),
        supportContact: input.supportContact.trim(),
        collectionWalletId: input.collectionWalletId,
        payoutWalletId: input.payoutWalletId,
        payoutDestinationLabel: input.payoutDestinationLabel?.trim() || undefined,
        currency: (input.currency ?? 'USD').toUpperCase(),
        returnPolicy: input.returnPolicy.trim(),
        fulfillmentResponsibility: input.fulfillmentResponsibility ?? 'seller',
        approvedChannels: input.approvedChannels ?? ['Storefront'],
        createdAt: now,
        updatedAt: now,
      }
      state.sellerProfiles.push(created)
      return created
    })
  }

  async function setGlobalPause(paused: boolean): Promise<{ globalPaused: boolean; globalPausedAt?: string }> {
    return mutate((state) => {
      state.globalPaused = paused
      state.globalPausedAt = paused ? nowIso() : undefined
      return { globalPaused: state.globalPaused, globalPausedAt: state.globalPausedAt }
    })
  }

  // ── Agent Grants, Pause Preview & Observe Only ────────────────────────

  async function getAgentGrant(agentKey: string): Promise<{ grant: AgentMoneyGrant; authority: EffectiveAuthority }> {
    return read((state) => {
      const grant = state.agentGrants.find((g) => g.agentKey === agentKey) ?? defaultGrant(agentKey, nowIso())
      return { grant, authority: resolveEffectiveAuthority(state, agentKey, nowIso()) }
    })
  }

  async function saveAgentGrant(
    agentKey: string,
    patch: Partial<Omit<AgentMoneyGrant, 'agentKey' | 'revision' | 'updatedAt'>>,
  ): Promise<{ grant: AgentMoneyGrant; authority: EffectiveAuthority }> {
    return mutate((state) => {
      const now = nowIso()
      let grant = state.agentGrants.find((g) => g.agentKey === agentKey)
      if (!grant) {
        grant = defaultGrant(agentKey, now)
        state.agentGrants.push(grant)
      }
      Object.assign(grant, patch, {
        currency: (patch.currency ?? grant.currency ?? 'USD').toUpperCase(),
        revision: grant.revision + 1,
        updatedAt: now,
      })
      return { grant, authority: resolveEffectiveAuthority(state, agentKey, now) }
    })
  }

  async function previewAgentPause(agentKey: string) {
    return read((state) => {
      const stoppedProposals = state.orders.filter(
        (o) =>
          o.source.agentKey === agentKey &&
          (o.state === 'proposed' || o.state === 'quoted' || o.state === 'needs_review'),
      ).length
      const openHolds = state.orders.filter((o) => o.source.agentKey === agentKey && o.reservation.active)
      const unshippedSales = state.saleOrders.filter(
        (s) =>
          s.agentKey === agentKey &&
          s.paymentStatus === 'paid' &&
          (s.fulfillmentStatus === 'unfulfilled' || s.fulfillmentStatus === 'packed'),
      )
      const openCommitments = allCommitments(state).filter(
        (c) => c.agentKey === agentKey && c.status !== 'resolved' && c.status !== 'cancelled',
      )
      return {
        agentKey,
        stoppedProposals,
        openHoldsCount: openHolds.length,
        unshippedSalesCount: unshippedSales.length,
        openCommitmentsCount: openCommitments.length,
        survivingItems: openCommitments.map((c) => ({
          id: c.id,
          title: c.title,
          counterparty: c.counterparty,
          dueDate: c.dueDate,
          remainingMinor: c.remainingMinor,
          currency: c.currency,
          href: c.linkedHref,
        })),
      }
    })
  }

  async function simulateAgentRules(
    agentKey: string,
    policy: ObserveOnlyPolicy,
    options?: { useSample?: boolean; proposals?: ObserveOnlyProposal[] },
  ): Promise<ObserveOnlyReport> {
    return read((state) => {
      if (options?.proposals) {
        return runObserveOnlySimulation(policy, options.proposals, 'custom')
      }
      const history: ObserveOnlyProposal[] = state.orders
        .filter((o) => o.source.agentKey === agentKey)
        .map((o) => ({
          id: o.id,
          at: o.createdAt,
          product: o.item.product,
          seller: o.item.seller,
          recipientLabel: o.delivery.recipientLabel,
          currency: o.pricing.currency,
          deliveredMinor: o.pricing.totalMinor,
        }))
      if (!options?.useSample && history.length > 0) {
        return runObserveOnlySimulation(policy, history, 'history')
      }
      return runObserveOnlySimulation(policy, sampleObserveOnlyProposals(), 'sample')
    })
  }

  // ── Purchasing Lifecycle (Proposals, Quotes, Checkout, Recovery, Refunds) ──

  async function proposePurchase(input: {
    requestId?: string
    owner?: AccountOwner
    environment?: 'live' | 'test'
    source: PurchaseOrder['source']
    listing: {
      url?: string
      seller: string
      storefront?: string
      product: string
      variant?: string
      quantity?: number
      observedPrice: MinorAmount
      comparablePrice?: MinorAmount
      comparableSource?: string
      returnTerms?: string
      warrantyTerms?: string
    }
    shippingMinor?: number
    taxMinor?: number
    profileId?: string
    walletId?: string
    addressId?: string
    recipientLabel?: string
    simulationMode?: PurchaseOrder['simulationMode']
    /** Enforce agent propose permission (true by default for broker calls; false only for owner-initiated UI rehearsals). */
    enforceAgentGrant?: boolean
  }): Promise<PurchaseOrder> {
    return mutate((state) => {
      const scope = `propose:${input.source.agentKey ?? 'owner'}`
      if (input.requestId) {
        const hit = idempotencyCheck<PurchaseOrder>(state, scope, input.requestId, input)
        if (hit) return hit
      }
      if (input.enforceAgentGrant !== false && input.source.kind === 'agent' && input.source.agentKey) {
        const authority = resolveEffectiveAuthority(state, input.source.agentKey, nowIso())
        if (!authority.canPropose) {
          throw new MoneyError(authority.limitingRule, 403, 'propose_disabled')
        }
      }
      const now = nowIso()
      const grant = input.source.agentKey
        ? state.agentGrants.find((g) => g.agentKey === input.source.agentKey)
        : undefined
      const profile = input.profileId
        ? state.purchasingProfiles.find((p) => p.id === input.profileId)
        : grant?.profileId
          ? state.purchasingProfiles.find((p) => p.id === grant.profileId)
          : state.purchasingProfiles.find((p) => p.isDefault)
      const resolvedWalletId =
        input.walletId ??
        grant?.walletId ??
        profile?.walletId ??
        state.wallets.find((w) => w.connectionStatus === 'connected' && !w.pausedLocally)?.id
      const resolvedWallet = resolvedWalletId ? state.wallets.find((w) => w.id === resolvedWalletId) : undefined
      const addrId = input.addressId ?? grant?.defaultAddressId ?? profile?.defaultAddressId
      const addr = addrId ? state.deliveryAddresses.find((a) => a.id === addrId) : undefined
      const shippingMinor = input.shippingMinor ?? 0
      const taxMinor = input.taxMinor ?? 0
      const itemMinor = input.listing.observedPrice.minor * (input.listing.quantity ?? 1)
      const totalMinor = itemMinor + shippingMinor + taxMinor
      const id = allocateReadableId(
        input.listing.product,
        state.orders.map((o) => o.id),
        now,
      )

      const order: PurchaseOrder = {
        id,
        revision: 1,
        environment: input.environment ?? (input.simulationMode ? 'test' : 'live'),
        owner: input.owner ?? resolvedWallet?.owner ?? profile?.owner ?? 'personal',
        profileId: profile?.id,
        profileRevision: profile?.revision,
        walletId: resolvedWallet?.id,
        billingProfileId: profile?.billingProfileId,
        source: input.source,
        state: 'proposed',
        simulationMode: input.simulationMode,
        item: {
          product: input.listing.product.trim(),
          variant: input.listing.variant?.trim() || undefined,
          quantity: input.listing.quantity ?? 1,
          url: input.listing.url?.trim() || undefined,
          seller: input.listing.seller.trim(),
          storefront: input.listing.storefront?.trim() || undefined,
          returnTerms: input.listing.returnTerms?.trim() || '30-day returns',
          warrantyTerms: input.listing.warrantyTerms?.trim() || undefined,
        },
        pricing: {
          currency: input.listing.observedPrice.currency.toUpperCase(),
          itemMinor,
          discountMinor: 0,
          shippingMinor,
          taxMinor,
          totalMinor,
          comparableMinor: input.listing.comparablePrice?.minor,
          comparableSource: input.listing.comparableSource,
          comparableAt: input.listing.comparablePrice ? now : undefined,
        },
        delivery: {
          recipientPersonSlug: addr?.personSlug,
          recipientLabel: addr ? `${addr.personName} → ${addr.label}` : input.recipientLabel,
          addressId: addr?.id,
          addressRevision: addr?.revision,
          addressSnapshot: addr ? addressSnapshotOf(addr) : undefined,
          method: 'Standard delivery',
          expectedWindow: '3–5 business days',
          status: 'pending',
        },
        decision: {
          required: true,
          kind: 'approve_order',
          summary: `Review ${input.listing.product.trim()} from ${input.listing.seller.trim()} for ${formatMinor({ currency: input.listing.observedPrice.currency, minor: totalMinor })}.`,
        },
        reservation: {
          active: false,
          amountMinor: 0,
          currency: input.listing.observedPrice.currency.toUpperCase(),
        },
        attempts: [],
        merchant: {
          receiptStatus: 'none',
          storeAccountMode: profile?.merchantAccountMode ?? 'guest',
        },
        payments: [],
        returns: {
          status: 'none',
          receivedRefundMinor: 0,
        },
        warranty: {
          status: input.listing.warrantyTerms ? 'documented' : 'unknown',
          instructions: input.listing.warrantyTerms,
        },
        evidence: [
          {
            id: randomUUID(),
            source: input.source.kind === 'agent' ? 'broker' : 'owner',
            fact: `Proposed by ${input.source.label} at ${formatMinor({ currency: input.listing.observedPrice.currency, minor: totalMinor })}.`,
            verified: false,
            eventAt: now,
            observedAt: now,
          },
        ],
        allocations: [],
        createdAt: now,
        updatedAt: now,
      }

      state.orders.push(order)
      if (input.requestId) recordIdempotency(state, scope, input.requestId, input, order)
      return order
    })
  }

  async function quoteOrder(
    orderId: string,
    input: {
      profileId?: string
      walletId?: string
      addressId?: string
      recipientLabel?: string
      shippingMinor?: number
      taxMinor?: number
      itemMinor?: number
      actor?: { kind: 'owner' } | { kind: 'agent'; agentKey: string }
    },
  ): Promise<PurchaseOrder> {
    return mutate((state) => {
      const order = state.orders.find((o) => o.id === orderId)
      if (!order) throw new MoneyError('Purchase order not found.', 404)
      if (order.state === 'processing' || order.state === 'unconfirmed' || order.state === 'confirmed') {
        throw new MoneyError('Cannot requote an order after submission started.', 409)
      }
      const now = nowIso()
      if (input.profileId) {
        const profile = state.purchasingProfiles.find((p) => p.id === input.profileId)
        if (!profile) throw new MoneyError('Selected purchasing profile not found.', 404)
        order.profileId = profile.id
        order.profileRevision = profile.revision
        order.walletId = profile.walletId
        order.billingProfileId = profile.billingProfileId
        order.owner = profile.owner
        order.merchant.storeAccountMode = profile.merchantAccountMode
      }
      if (input.walletId) {
        const wallet = state.wallets.find((w) => w.id === input.walletId)
        if (!wallet) throw new MoneyError('Selected payment method not found.', 404)
        order.walletId = wallet.id
        order.owner = wallet.owner
      }
      if (input.addressId) {
        const addr = state.deliveryAddresses.find((a) => a.id === input.addressId)
        if (!addr) throw new MoneyError('Selected delivery address not found.', 404)
        order.delivery.addressId = addr.id
        order.delivery.addressRevision = addr.revision
        order.delivery.recipientPersonSlug = addr.personSlug
        order.delivery.recipientLabel = `${addr.personName} → ${addr.label}`
        order.delivery.addressSnapshot = addressSnapshotOf(addr)
      } else if (input.recipientLabel) {
        order.delivery.recipientLabel = input.recipientLabel
      }
      if (input.itemMinor !== undefined) order.pricing.itemMinor = input.itemMinor
      if (input.shippingMinor !== undefined) order.pricing.shippingMinor = input.shippingMinor
      if (input.taxMinor !== undefined) order.pricing.taxMinor = input.taxMinor
      order.pricing.totalMinor =
        order.pricing.itemMinor - order.pricing.discountMinor + order.pricing.shippingMinor + order.pricing.taxMinor

      order.revision += 1
      order.state = 'quoted'
      order.reasonCode = undefined
      order.reasonMessage = undefined
      order.decision = {
        required: true,
        kind: 'approve_order',
        summary: `Quoted at ${formatMinor({ currency: order.pricing.currency, minor: order.pricing.totalMinor })} delivered.`,
        boundRevision: order.revision,
      }
      order.evidence.push({
        id: randomUUID(),
        source: 'merchant',
        fact: `Verified quote rev ${order.revision}: ${formatMinor({ currency: order.pricing.currency, minor: order.pricing.totalMinor })} (${order.delivery.recipientLabel ?? 'recipient pending'}).`,
        verified: true,
        eventAt: now,
        observedAt: now,
      })
      order.updatedAt = now
      return order
    })
  }

  /**
   * Execute checkout with atomic budget reservation BEFORE any external provider/store action,
   * never holding the lock across external network calls.
   */
  async function submitPurchase(input: {
    orderId: string
    requestId: string
    quoteRevision?: number
    actor: { kind: 'owner' } | { kind: 'agent'; agentKey: string }
    profileId?: string
    walletId?: string
    addressId?: string
  }): Promise<PurchaseOrder> {
    const scope = `purchase:${input.orderId}:${input.actor.kind === 'agent' ? input.actor.agentKey : 'owner'}`

    // Phase 1: Atomically verify authority, recheck terms, reserve budget, and save attempt before any external effect.
    const prepared = await mutate((state) => {
      const hit = idempotencyCheck<PurchaseOrder>(state, scope, input.requestId, {
        orderId: input.orderId,
        quoteRevision: input.quoteRevision,
      })
      if (hit) return { alreadyDone: hit }

      const order = state.orders.find((o) => o.id === input.orderId)
      if (!order) throw new MoneyError('Purchase order not found.', 404)
      if (order.state === 'unconfirmed' || order.state === 'processing') {
        throw new MoneyError(
          'This order has an unresolved submission. Run Check status before attempting anything else.',
          409,
          'store_unconfirmed',
        )
      }
      if (order.state === 'confirmed') {
        return { alreadyDone: order }
      }
      if (input.quoteRevision !== undefined && order.revision !== input.quoteRevision) {
        throw new MoneyError(
          'The quote changed since you reviewed it. Inspect the latest terms before approving.',
          409,
          'quote_changed',
        )
      }

      const now = nowIso()

      if (input.actor.kind === 'owner') {
        if (input.profileId) {
          const p = state.purchasingProfiles.find((prof) => prof.id === input.profileId)
          if (p) {
            order.profileId = p.id
            order.profileRevision = p.revision
            order.walletId = p.walletId
            order.billingProfileId = p.billingProfileId
            order.owner = p.owner
          }
        }
        if (input.walletId) {
          const w = state.wallets.find((wal) => wal.id === input.walletId)
          if (w) {
            order.walletId = w.id
            order.owner = w.owner
          }
        }
        if (input.addressId) {
          const addr = state.deliveryAddresses.find((a) => a.id === input.addressId)
          if (addr) {
            order.delivery.addressId = addr.id
            order.delivery.addressRevision = addr.revision
            order.delivery.recipientPersonSlug = addr.personSlug
            order.delivery.recipientLabel = `${addr.personName} → ${addr.label}`
            order.delivery.addressSnapshot = addressSnapshotOf(addr)
          }
        }
      }

      // Check address revision freshness
      if (order.delivery.addressId) {
        const currentAddr = state.deliveryAddresses.find((a) => a.id === order.delivery.addressId)
        if (
          currentAddr &&
          order.delivery.addressRevision !== undefined &&
          currentAddr.revision !== order.delivery.addressRevision
        ) {
          order.state = 'needs_review'
          order.reasonCode = 'address_changed'
          order.reasonMessage =
            'The delivery address changed after quoting. Review the updated label before submitting.'
          order.decision = {
            required: true,
            kind: 'approve_order',
            summary: order.reasonMessage,
          }
          order.delivery.addressRevision = currentAddr.revision
          order.delivery.addressSnapshot = addressSnapshotOf(currentAddr)
          order.revision += 1
          order.updatedAt = now
          return { alreadyDone: order }
        }
      }

      // If an agent is submitting, enforce every grant & shared profile cap atomically!
      let allowedCheckoutDomains: string[] | undefined
      if (input.actor.kind === 'agent') {
        const actorKey = input.actor.agentKey
        const evalResult = evaluateAgentPurchase(
          state,
          actorKey,
          {
            seller: order.item.seller,
            listingUrl: order.item.url,
            environment: order.environment,
            recipientLabel: order.delivery.recipientLabel,
            recipientPersonSlug: order.delivery.recipientPersonSlug,
            addressId: order.delivery.addressId,
            currency: order.pricing.currency,
            totalMinor: order.pricing.totalMinor,
          },
          now,
        )
        if (evalResult.decision === 'blocked') {
          order.state = 'blocked'
          order.reasonCode = evalResult.reasonCode
          order.reasonMessage = evalResult.message
          order.updatedAt = now
          order.evidence.push({
            id: randomUUID(),
            source: 'broker',
            fact: `Blocked: ${evalResult.message}`,
            verified: true,
            eventAt: now,
            observedAt: now,
          })
          recordIdempotency(
            state,
            scope,
            input.requestId,
            { orderId: input.orderId, quoteRevision: input.quoteRevision },
            order,
          )
          return { alreadyDone: order }
        }
        if (evalResult.decision === 'review') {
          order.state = 'needs_review'
          order.reasonCode = evalResult.reasonCode
          order.reasonMessage = evalResult.message
          order.decision = {
            required: true,
            kind: 'approve_order',
            summary: evalResult.message,
            boundRevision: order.revision,
          }
          order.updatedAt = now
          order.evidence.push({
            id: randomUUID(),
            source: 'broker',
            fact: `Routed to Needs You: ${evalResult.message}`,
            verified: true,
            eventAt: now,
            observedAt: now,
          })
          recordIdempotency(
            state,
            scope,
            input.requestId,
            { orderId: input.orderId, quoteRevision: input.quoteRevision },
            order,
          )
          return { alreadyDone: order }
        }
        const grant = state.agentGrants.find((g) => g.agentKey === actorKey)!
        const grantDomains = extractGrantAllowedDomains(grant).allowedDomains
        if (grantDomains.length > 0) allowedCheckoutDomains = grantDomains
        const profile = grant.profileId ? state.purchasingProfiles.find((p) => p.id === grant.profileId) : undefined
        const resolvedWalletId = grant.walletId ?? profile?.walletId
        const resolvedWallet = resolvedWalletId ? state.wallets.find((w) => w.id === resolvedWalletId) : undefined
        if (profile) {
          order.profileId = profile.id
          order.profileRevision = profile.revision
          order.billingProfileId = profile.billingProfileId
        }
        if (resolvedWallet) {
          order.walletId = resolvedWallet.id
          order.owner = resolvedWallet.owner
        } else if (profile) {
          order.owner = profile.owner
        }
        order.decision = {
          required: false,
          approvedBy: 'grant',
          grantRevision: grant.revision,
          decidedAt: now,
          boundRevision: order.revision,
        }
      } else {
        order.decision = {
          required: false,
          approvedBy: 'owner',
          decidedAt: now,
          boundRevision: order.revision,
        }
      }

      // Resolve payment wallet — for simulated orders with no wallet configured, use a clear simulated wallet.
      const wallet = order.walletId ? state.wallets.find((w) => w.id === order.walletId) : undefined
      if (order.environment === 'live') {
        if (!wallet) {
          throw new MoneyError('Choose a connected payment method before buying.', 400, 'method_required')
        }
        if (wallet.pausedLocally || wallet.connectionStatus === 'disconnected') {
          throw new MoneyError(
            `${wallet.label} is unavailable or paused. Reconnect it or choose another method.`,
            409,
            'method_unavailable',
          )
        }
      }

      const profile = order.profileId ? state.purchasingProfiles.find((p) => p.id === order.profileId) : undefined
      const address = order.delivery.addressId
        ? state.deliveryAddresses.find((a) => a.id === order.delivery.addressId)
        : undefined
      const billing = order.billingProfileId
        ? state.billingProfiles.find((b) => b.id === order.billingProfileId)
        : undefined
      const reserveAmountMinor =
        wallet?.provider === 'privacy' &&
        order.environment === 'live' &&
        (profile?.allowWholeDollarCeiling ?? true) &&
        order.pricing.totalMinor % 100 !== 0
          ? Math.ceil(order.pricing.totalMinor / 100) * 100
          : order.pricing.totalMinor

      // Reserve budget atomically BEFORE external call.
      order.reservation = {
        active: true,
        amountMinor: reserveAmountMinor,
        currency: order.pricing.currency,
        reservedAt: now,
      }
      order.state = 'processing'
      const attemptId = randomUUID()
      order.attempts.push({
        id: attemptId,
        requestId: input.requestId,
        kind: 'card_issue',
        status: 'started',
        message: 'Preparing single-use payment instrument.',
        startedAt: now,
        updatedAt: now,
      })
      order.updatedAt = now
      return {
        alreadyDone: null,
        attemptId,
        wallet: wallet ?? null,
        profile: profile ? structuredClone(profile) : null,
        address: address ? structuredClone(address) : undefined,
        billing: billing ? structuredClone(billing) : undefined,
        allowedDomains: allowedCheckoutDomains,
        snapshot: structuredClone(order),
      }
    })

    if (prepared.alreadyDone) return prepared.alreadyDone

    // Phase 2: External provider / virtual browser checkout OUTSIDE the process lock.
    const { snapshot, wallet, profile, address, billing, attemptId, allowedDomains } = prepared
    const correlationTag = `[sky:${attemptId.slice(0, 8)}]`
    const isSimulatedExecution =
      snapshot.environment === 'test' || wallet?.provider === 'simulated' || wallet?.environment === 'test'
    let livePrivacyKey: string | null = null
    let cardResult: IssuedCardResult
    if (!isSimulatedExecution) {
      if (wallet && wallet.provider === 'privacy') {
        livePrivacyKey = (await options.privacy?.readKey()) ?? null
        cardResult = !livePrivacyKey
          ? {
              ok: false,
              message:
                'Privacy is not connected. Reconnect Privacy in Money → Payment & Shipping or Settings → Connections.',
            }
          : await options.privacy!.client.createSingleUseCard(livePrivacyKey, {
              amountMinor: snapshot.pricing.totalMinor,
              currency: snapshot.pricing.currency,
              memo: `${correlationTag} ${snapshot.item.seller} · ${snapshot.item.product}`,
              fundingToken: wallet.externalRef,
              allowWholeDollarCeiling: profile?.allowWholeDollarCeiling ?? true,
            })
      } else {
        // Fail closed for non-Privacy live wallets (manual, exodus, xo_cash): never issue or submit a simulated 4242 card.
        cardResult = {
          ok: false,
          unsupported: true,
          message: `${wallet ? `${wallet.label} (${wallet.provider})` : 'This payment method'} cannot issue single-use virtual cards for live automated checkout. Connect Privacy.com or finish checkout at the store.`,
        }
      }
    } else {
      cardResult = simulateCardIssuance(
        wallet ?? {
          id: 'simulated-issuer',
          owner: snapshot.owner,
          kind: 'card_issuer',
          provider: 'simulated',
          label: 'Simulated Exact-Cent Issuer',
          maskedIdentity: 'SIM •••• 0000',
          connectionStatus: 'simulated',
          pausedLocally: false,
          providerFreezeStatus: 'none',
          supportedActions: ['issue_card'],
          balances: [],
          environment: 'test',
          createdAt: snapshot.createdAt,
          updatedAt: snapshot.updatedAt,
        },
        snapshot,
      )
    }

    if (!cardResult.ok) {
      return mutate((state) => {
        const order = state.orders.find((o) => o.id === snapshot.id)!
        const now = nowIso()
        const attempt = order.attempts.find((a) => a.id === attemptId)
        if (attempt) {
          attempt.status = cardResult.unconfirmed ? 'unconfirmed' : 'failed'
          attempt.message = cardResult.message
          attempt.updatedAt = now
        }
        if (cardResult.unconfirmed) {
          order.state = 'unconfirmed'
          order.reasonCode = 'card_unconfirmed'
          order.reasonMessage = cardResult.message
          order.decision = { required: true, kind: 'uncertain_order', summary: cardResult.message }
        } else {
          order.state = cardResult.unsupported ? 'needs_input' : 'blocked'
          order.reasonCode = cardResult.unsupported ? 'provider_unsupported' : 'card_declined'
          order.reasonMessage = cardResult.message
          order.reservation.active = false
          order.reservation.releasedAt = now
        }
        order.evidence.push({
          id: randomUUID(),
          source: 'provider',
          fact: cardResult.message,
          verified: !cardResult.unconfirmed,
          eventAt: now,
          observedAt: now,
        })
        order.updatedAt = now
        recordIdempotency(
          state,
          scope,
          input.requestId,
          { orderId: input.orderId, quoteRevision: input.quoteRevision },
          order,
        )
        return order
      })
    }

    // Live virtual-browser checkout runs ONLY when a real live card was issued (or explicit test options.checkout on simulated orders).
    const hasRealLiveCard = Boolean(
      !isSimulatedExecution && wallet?.provider === 'privacy' && cardResult.ok && cardResult.secret,
    )
    const useVirtualBrowser =
      Boolean(snapshot.item.url) &&
      Boolean(cardResult.secret) &&
      (hasRealLiveCard || (isSimulatedExecution && Boolean(options.checkout)))
    const merchantResult = useVirtualBrowser
      ? await (options.checkout ?? executeVirtualBrowserCheckout)({
          order: snapshot,
          card: cardResult.secret!,
          address,
          billing,
          allowedDomains,
          screenshotsDir: path.join(options.dataDir, 'screenshots'),
        })
      : !isSimulatedExecution
        ? {
            status: 'needs_input' as const,
            message: !snapshot.item.url
              ? 'Issued single-use card, but no store checkout URL was supplied. Add the product/checkout URL or finish at the store.'
              : 'Privacy did not return usable single-use card details for automated browser checkout. Finish checkout directly at the store.',
          }
        : simulateMerchantSubmission(snapshot)

    // If checkout did not submit (price changed, declined, or needs manual input), close any live Privacy card immediately.
    let closedUnusedCard = false
    if (
      livePrivacyKey &&
      cardResult.providerRef &&
      (merchantResult.status === 'price_changed' ||
        merchantResult.status === 'declined' ||
        merchantResult.status === 'needs_input')
    ) {
      const closed = await options.privacy!.client.closeCard(livePrivacyKey, cardResult.providerRef)
      closedUnusedCard = closed.ok
    }

    // Phase 3: Reacquire lock and reconcile verified outcome.
    return mutate((state) => {
      const order = state.orders.find((o) => o.id === snapshot.id)!
      const now = nowIso()
      const cardAttempt = order.attempts.find((a) => a.id === attemptId)
      if (cardAttempt) {
        cardAttempt.status = 'succeeded'
        cardAttempt.providerRef = cardResult.providerRef
        cardAttempt.cardLast4 = cardResult.cardLast4
        cardAttempt.cardLimitMinor = cardResult.cardLimitMinor
        cardAttempt.cardState = closedUnusedCard ? 'closed' : cardResult.cardState
        cardAttempt.message = cardResult.message
        cardAttempt.updatedAt = now
      }
      if (merchantResult.screenshotPath) {
        order.merchant.checkoutScreenshotPath = merchantResult.screenshotPath
      }
      const methodLabel = `${wallet?.label ?? 'Simulated single-use card'} •••• ${cardResult.cardLast4 ?? '0000'}`

      if (merchantResult.status === 'needs_input') {
        order.state = 'needs_input'
        order.reasonCode = 'checkout_needs_user'
        order.reasonMessage = merchantResult.message
        order.reservation.active = false
        order.reservation.releasedAt = now
        order.decision = {
          required: true,
          kind: 'missing_info',
          summary: merchantResult.message,
          boundRevision: order.revision,
        }
        order.attempts.push({
          id: randomUUID(),
          requestId: input.requestId,
          kind: 'checkout_submit',
          status: 'failed',
          message: merchantResult.message,
          startedAt: now,
          updatedAt: now,
        })
        order.evidence.push({
          id: randomUUID(),
          source: 'merchant',
          fact: merchantResult.message,
          verified: true,
          eventAt: now,
          observedAt: now,
        })
        order.updatedAt = now
        recordIdempotency(
          state,
          scope,
          input.requestId,
          { orderId: input.orderId, quoteRevision: input.quoteRevision },
          order,
        )
        return order
      }

      if (merchantResult.status === 'price_changed' && merchantResult.newTotalMinor !== undefined) {
        order.previousTotalMinor = order.pricing.totalMinor
        order.pricing.shippingMinor += merchantResult.newTotalMinor - order.pricing.totalMinor
        order.pricing.totalMinor = merchantResult.newTotalMinor
        order.revision += 1
        order.state = 'needs_review'
        order.reasonCode = 'quote_changed'
        order.reasonMessage = merchantResult.message
        order.simulationMode = 'normal'
        order.reservation.active = false
        order.reservation.releasedAt = now
        if (cardAttempt) cardAttempt.cardState = 'closed'
        order.decision = {
          required: true,
          kind: 'price_change',
          summary: `${order.item.product} went from ${formatMinor({ currency: order.pricing.currency, minor: order.previousTotalMinor })} to ${formatMinor({ currency: order.pricing.currency, minor: order.pricing.totalMinor })}. ${merchantResult.message}`,
          boundRevision: order.revision,
        }
        order.evidence.push({
          id: randomUUID(),
          source: 'merchant',
          fact: merchantResult.message,
          verified: true,
          eventAt: now,
          observedAt: now,
        })
        order.updatedAt = now
        recordIdempotency(
          state,
          scope,
          input.requestId,
          { orderId: input.orderId, quoteRevision: input.quoteRevision },
          order,
        )
        return order
      }

      if (merchantResult.status === 'declined') {
        order.state = 'cancelled'
        order.reasonCode = 'merchant_declined'
        order.reasonMessage = merchantResult.message
        order.reservation.active = false
        order.reservation.releasedAt = now
        if (cardAttempt) cardAttempt.cardState = 'closed'
        order.attempts.push({
          id: randomUUID(),
          requestId: input.requestId,
          kind: 'checkout_submit',
          status: 'failed',
          message: merchantResult.message,
          startedAt: now,
          updatedAt: now,
        })
        order.evidence.push({
          id: randomUUID(),
          source: 'merchant',
          fact: merchantResult.message,
          verified: true,
          eventAt: now,
          observedAt: now,
        })
        order.updatedAt = now
        recordIdempotency(
          state,
          scope,
          input.requestId,
          { orderId: input.orderId, quoteRevision: input.quoteRevision },
          order,
        )
        return order
      }

      if (merchantResult.status === 'unconfirmed') {
        order.state = 'unconfirmed'
        order.reasonCode = 'store_unconfirmed'
        order.reasonMessage = merchantResult.message
        // Keep reservation ACTIVE so budget cannot be double-spent while uncertain!
        order.decision = {
          required: true,
          kind: 'uncertain_order',
          summary: merchantResult.message,
        }
        order.attempts.push({
          id: randomUUID(),
          requestId: input.requestId,
          kind: 'checkout_submit',
          status: 'unconfirmed',
          message: merchantResult.message,
          startedAt: now,
          updatedAt: now,
        })
        order.payments.push({
          id: randomUUID(),
          kind: 'authorization',
          amountMinor: order.pricing.totalMinor,
          currency: order.pricing.currency,
          methodLabel,
          status: 'pending',
          occurredAt: now,
          observedAt: now,
        })
        order.evidence.push({
          id: randomUUID(),
          source: 'merchant',
          fact: merchantResult.message,
          verified: false,
          eventAt: now,
          observedAt: now,
        })
        order.updatedAt = now
        recordIdempotency(
          state,
          scope,
          input.requestId,
          { orderId: input.orderId, quoteRevision: input.quoteRevision },
          order,
        )
        return order
      }

      // Confirmed!
      order.state = 'confirmed'
      order.reasonCode = undefined
      order.reasonMessage = undefined
      order.reservation.active = false
      order.reservation.convertedToSpendAt = now
      order.merchant.orderNumber = merchantResult.orderNumber
      order.merchant.confirmedAt = now
      order.merchant.receiptRef = merchantResult.receiptRef
      order.merchant.receiptStatus = 'verified'
      order.attempts.push({
        id: randomUUID(),
        requestId: input.requestId,
        kind: 'checkout_submit',
        status: 'succeeded',
        providerRef: merchantResult.orderNumber,
        message: merchantResult.message,
        startedAt: now,
        updatedAt: now,
      })
      order.payments.push({
        id: randomUUID(),
        kind: 'settlement',
        amountMinor: order.pricing.totalMinor,
        currency: order.pricing.currency,
        methodLabel,
        providerEventId: `settle:${merchantResult.orderNumber}`,
        status: 'posted',
        occurredAt: now,
        observedAt: now,
      })
      order.evidence.push({
        id: randomUUID(),
        source: 'merchant',
        eventId: merchantResult.orderNumber,
        fact: merchantResult.message,
        verified: true,
        eventAt: now,
        observedAt: now,
      })
      order.updatedAt = now
      recordIdempotency(
        state,
        scope,
        input.requestId,
        { orderId: input.orderId, quoteRevision: input.quoteRevision },
        order,
      )
      return order
    })
  }

  async function declineOrder(orderId: string, reason = 'Declined by owner.'): Promise<PurchaseOrder> {
    return mutate((state) => {
      const order = state.orders.find((o) => o.id === orderId)
      if (!order) throw new MoneyError('Purchase order not found.', 404)
      if (order.state === 'confirmed') throw new MoneyError('Confirmed orders cannot be declined.', 409)
      const now = nowIso()
      order.state = 'cancelled'
      order.reasonCode = 'declined'
      order.reasonMessage = reason
      order.decision = { required: false, approvedBy: 'owner', decidedAt: now }
      if (order.reservation.active) {
        order.reservation.active = false
        order.reservation.releasedAt = now
      }
      order.evidence.push({
        id: randomUUID(),
        source: 'owner',
        fact: reason,
        verified: true,
        eventAt: now,
        observedAt: now,
      })
      order.updatedAt = now
      return order
    })
  }

  /** Read-only/reconciliation status lookup: safe to repeat, never authorizes or submits another order. */
  async function checkOrderStatus(orderId: string): Promise<PurchaseOrder> {
    const pre = await read((state) => {
      const order = state.orders.find((o) => o.id === orderId)
      if (!order) throw new MoneyError('Purchase order not found.', 404)
      const wallet = order.walletId ? state.wallets.find((w) => w.id === order.walletId) : undefined
      return { order: structuredClone(order), wallet: wallet ? structuredClone(wallet) : undefined }
    })

    // Live Privacy.com reconciliation: check issued card by token or correlation memo + list its real transactions.
    if (pre.order.environment === 'live' && pre.wallet?.provider === 'privacy' && options.privacy) {
      const apiKey = await options.privacy.readKey()
      if (!apiKey) {
        throw new MoneyError('Privacy is not connected. Reconnect Privacy before checking live card status.', 400)
      }
      const cardAttempt = [...pre.order.attempts].reverse().find((a) => a.kind === 'card_issue')
      let cardToken = cardAttempt?.providerRef
      let recoveredLast4 = cardAttempt?.cardLast4
      let recoveredState = cardAttempt?.cardState

      if (!cardToken && cardAttempt) {
        const found = await options.privacy.client.findCardByMemo(apiKey, `[sky:${cardAttempt.id.slice(0, 8)}]`)
        if (found.ok && found.card) {
          cardToken = found.card.token
          recoveredLast4 = found.card.lastFour
          recoveredState = found.card.state
        }
      } else if (cardToken) {
        const current = await options.privacy.client.getCard(apiKey, cardToken)
        if (current.ok) {
          recoveredLast4 = current.card.lastFour
          recoveredState = current.card.state
        }
      }

      const txRes = cardToken
        ? await options.privacy.client.listTransactions(apiKey, { cardToken })
        : { ok: true as const, transactions: [] }

      return mutate((state) => {
        const order = state.orders.find((o) => o.id === orderId)!
        const now = nowIso()
        const attempt = cardAttempt ? order.attempts.find((a) => a.id === cardAttempt.id) : undefined
        if (attempt && cardToken) {
          attempt.providerRef = cardToken
          attempt.cardLast4 = recoveredLast4 ?? attempt.cardLast4
          attempt.cardState = recoveredState ?? attempt.cardState
          attempt.status = 'succeeded'
          attempt.updatedAt = now
        }
        const txs = txRes.ok ? txRes.transactions : []
        const approvedTx = txs.find((t) => t.result.toUpperCase() === 'APPROVED')
        const declinedTx = !approvedTx ? txs.find((t) => t.result.toUpperCase() === 'DECLINED') : undefined

        if (approvedTx) {
          const settled =
            approvedTx.status.toUpperCase() === 'SETTLED' || approvedTx.status.toUpperCase() === 'SETTLING'
          const evId = `priv_tx:${approvedTx.token}`
          if (!state.processedEvents[evId]) {
            state.processedEvents[evId] = now
            order.payments.push({
              id: randomUUID(),
              kind: settled ? 'settlement' : 'authorization',
              amountMinor: approvedTx.amountMinor || order.pricing.totalMinor,
              currency: order.pricing.currency,
              methodLabel: `${pre.wallet!.label} •••• ${recoveredLast4 ?? '0000'}`,
              providerEventId: evId,
              status: settled ? 'posted' : 'pending',
              occurredAt: approvedTx.createdAt,
              observedAt: now,
            })
          }
          if (order.state === 'unconfirmed') {
            order.state = 'confirmed'
            order.reasonCode = undefined
            order.reasonMessage = undefined
            order.decision.required = false
            order.reservation.active = false
            order.reservation.convertedToSpendAt = now
            order.merchant.orderNumber =
              order.merchant.orderNumber ?? `PRIV-${approvedTx.token.slice(0, 8).toUpperCase()}`
            order.merchant.confirmedAt = order.merchant.confirmedAt ?? approvedTx.createdAt
            order.merchant.receiptStatus = 'verified'
          }
          order.evidence.push({
            id: randomUUID(),
            source: 'provider',
            eventId: evId,
            fact: `Privacy confirmed ${approvedTx.status.toLowerCase()} charge of ${formatMinor({ currency: order.pricing.currency, minor: approvedTx.amountMinor || order.pricing.totalMinor })} at ${approvedTx.merchantName}.`,
            verified: true,
            eventAt: approvedTx.createdAt,
            observedAt: now,
          })
        } else if (declinedTx) {
          order.state = 'cancelled'
          order.reasonCode = 'card_declined'
          order.reasonMessage = `Privacy reported a declined transaction at ${declinedTx.merchantName}.`
          order.decision.required = false
          order.reservation.active = false
          order.reservation.releasedAt = now
          order.evidence.push({
            id: randomUUID(),
            source: 'provider',
            eventId: `priv_tx:${declinedTx.token}`,
            fact: order.reasonMessage,
            verified: true,
            eventAt: declinedTx.createdAt,
            observedAt: now,
          })
        } else {
          const msg = cardToken
            ? `Privacy card •••• ${recoveredLast4 ?? '0000'} is ${recoveredState ?? 'open'} with no transactions yet.`
            : 'No Privacy card was found for this attempt.'
          order.evidence.push({
            id: randomUUID(),
            source: 'provider',
            fact: msg,
            verified: true,
            eventAt: now,
            observedAt: now,
          })
        }
        order.attempts.push({
          id: randomUUID(),
          requestId: `check-${randomUUID().slice(0, 8)}`,
          kind: 'status_check',
          status: approvedTx ? 'succeeded' : 'unconfirmed',
          providerRef: cardToken,
          message: order.evidence.at(-1)?.fact ?? 'Checked Privacy status.',
          startedAt: now,
          updatedAt: now,
        })
        order.updatedAt = now
        return order
      })
    }

    return mutate((state) => {
      const order = state.orders.find((o) => o.id === orderId)
      if (!order) throw new MoneyError('Purchase order not found.', 404)
      const now = nowIso()
      if (order.state !== 'unconfirmed') {
        order.evidence.push({
          id: randomUUID(),
          source: 'merchant',
          fact: `Status checked: order remains ${order.state}.`,
          verified: true,
          eventAt: now,
          observedAt: now,
        })
        order.updatedAt = now
        return order
      }
      const lookup = simulateMerchantLookup(order)
      order.attempts.push({
        id: randomUUID(),
        requestId: `check-${randomUUID().slice(0, 8)}`,
        kind: 'status_check',
        status: lookup.found ? 'succeeded' : 'unconfirmed',
        providerRef: lookup.orderNumber,
        message: lookup.message,
        startedAt: now,
        updatedAt: now,
      })
      if (lookup.found) {
        order.state = 'confirmed'
        order.reasonCode = undefined
        order.reasonMessage = undefined
        order.decision.required = false
        order.reservation.active = false
        order.reservation.convertedToSpendAt = now
        order.merchant.orderNumber = lookup.orderNumber
        order.merchant.confirmedAt = now
        order.merchant.receiptRef = lookup.receiptRef
        order.merchant.receiptStatus = 'verified'
        const auth = order.payments.find((p) => p.kind === 'authorization' && p.status === 'pending')
        if (auth) {
          auth.kind = 'settlement'
          auth.status = 'posted'
          auth.observedAt = now
        }
        order.evidence.push({
          id: randomUUID(),
          source: 'merchant',
          eventId: lookup.orderNumber,
          fact: lookup.message,
          verified: true,
          eventAt: now,
          observedAt: now,
        })
      } else {
        order.evidence.push({
          id: randomUUID(),
          source: 'merchant',
          fact: lookup.message,
          verified: true,
          eventAt: now,
          observedAt: now,
        })
      }
      order.updatedAt = now
      return order
    })
  }

  async function updateOrderDelivery(
    orderId: string,
    patch: {
      status: PurchaseOrder['delivery']['status']
      carrier?: string
      trackingNumber?: string
      expectedWindow?: string
    },
  ): Promise<PurchaseOrder> {
    return mutate((state) => {
      const order = state.orders.find((o) => o.id === orderId)
      if (!order) throw new MoneyError('Purchase order not found.', 404)
      const now = nowIso()
      order.delivery.status = patch.status
      if (patch.carrier !== undefined) order.delivery.carrier = patch.carrier.trim() || undefined
      if (patch.trackingNumber !== undefined) order.delivery.trackingNumber = patch.trackingNumber.trim() || undefined
      if (patch.expectedWindow !== undefined) order.delivery.expectedWindow = patch.expectedWindow.trim() || undefined
      if (patch.status === 'delivered') order.delivery.deliveredAt = now
      order.evidence.push({
        id: randomUUID(),
        source: 'carrier',
        fact: `Delivery status: ${patch.status.replace('_', ' ')}${patch.trackingNumber ? ` (${patch.trackingNumber})` : ''}.`,
        verified: true,
        eventAt: now,
        observedAt: now,
      })
      order.updatedAt = now
      return order
    })
  }

  /** Record a return initiation or provider refund credit with strict eventId deduplication. */
  async function recordOrderRefund(
    orderId: string,
    input: {
      action: 'start_return' | 'post_credit'
      expectedRefundMinor?: number
      excludedShippingMinor?: number
      expectedDate?: string
      trackingNumber?: string
      creditMinor?: number
      providerEventId?: string
      notes?: string
    },
  ): Promise<{ order: PurchaseOrder; deduplicated: boolean }> {
    return mutate((state) => {
      const order = state.orders.find((o) => o.id === orderId)
      if (!order) throw new MoneyError('Purchase order not found.', 404)
      const now = nowIso()
      if (input.action === 'start_return') {
        const expected = input.expectedRefundMinor ?? order.pricing.itemMinor
        order.returns = {
          status: input.trackingNumber ? 'in_transit' : 'requested',
          expectedRefundMinor: expected,
          excludedShippingMinor: input.excludedShippingMinor ?? order.pricing.shippingMinor,
          receivedRefundMinor: order.returns.receivedRefundMinor,
          trackingNumber: input.trackingNumber?.trim() || order.returns.trackingNumber,
          expectedDate: input.expectedDate || order.returns.expectedDate,
          notes: input.notes?.trim() || order.returns.notes,
        }
        order.evidence.push({
          id: randomUUID(),
          source: 'merchant',
          fact: `Return accepted — ${formatMinor({ currency: order.pricing.currency, minor: expected })} refund expected.`,
          verified: true,
          eventAt: now,
          observedAt: now,
        })
        order.updatedAt = now
        return { order, deduplicated: false }
      }

      const creditMinor = input.creditMinor ?? 0
      if (creditMinor <= 0) throw new MoneyError('Refund credit must be greater than zero.', 400)
      const eventId = input.providerEventId?.trim()
      if (eventId) {
        const key = dedupeKey('refund', order.id, eventId)
        if (state.processedEvents[key]) {
          return { order, deduplicated: true }
        }
        state.processedEvents[key] = now
      }
      order.returns.receivedRefundMinor += creditMinor
      const expected = order.returns.expectedRefundMinor ?? order.pricing.totalMinor
      order.returns.status = order.returns.receivedRefundMinor >= expected ? 'completed' : 'received'
      order.payments.push({
        id: randomUUID(),
        kind: 'refund',
        amountMinor: creditMinor,
        currency: order.pricing.currency,
        methodLabel: order.payments[0]?.methodLabel ?? 'Original method',
        providerEventId: eventId,
        status: 'posted',
        occurredAt: now,
        observedAt: now,
      })
      order.evidence.push({
        id: randomUUID(),
        source: 'provider',
        eventId,
        fact: `Posted ${formatMinor({ currency: order.pricing.currency, minor: creditMinor })} refund credit${order.returns.receivedRefundMinor < expected ? ` (${formatMinor({ currency: order.pricing.currency, minor: expected - order.returns.receivedRefundMinor })} still expected)` : ' · refund complete'}.`,
        verified: true,
        eventAt: now,
        observedAt: now,
      })
      order.updatedAt = now
      return { order, deduplicated: false }
    })
  }

  async function saveOrderAllocations(orderId: string, allocations: ProjectAllocation[]): Promise<PurchaseOrder> {
    return mutate((state) => {
      const order = state.orders.find((o) => o.id === orderId)
      if (!order) throw new MoneyError('Purchase order not found.', 404)
      const sum = allocations.reduce((acc, a) => acc + a.amountMinor, 0)
      if (sum > order.pricing.totalMinor) {
        throw new MoneyError(
          `Allocated total (${formatMinor({ currency: order.pricing.currency, minor: sum })}) cannot exceed order total (${formatMinor({ currency: order.pricing.currency, minor: order.pricing.totalMinor })}).`,
          400,
        )
      }
      order.allocations = allocations.filter((a) => a.projectName.trim() && a.amountMinor > 0)
      order.updatedAt = nowIso()
      return order
    })
  }

  // ── Payments (Send / Receive / Request / Transfer / Repeat) ───────────

  async function createPayment(input: {
    owner: AccountOwner
    direction: PaymentDirection
    partyName: string
    partyPersonSlug?: string
    destinationLabel: string
    purpose: string
    role?: PaymentRecord['role']
    amount: MinorAmount
    fee?: MinorAmount
    sourceWalletId?: string
    destinationWalletId?: string
    deadline?: string
    allowPartial?: boolean
    expectedArrival?: string
    environment?: 'live' | 'test'
    repeat?: PaymentRecord['repeat']
    confirmed?: boolean
  }): Promise<PaymentRecord> {
    return mutate((state) => {
      const now = nowIso()
      const id = allocateReadableId(
        `${input.direction}-${input.partyName}`,
        state.payments.map((p) => p.id),
        now,
      )
      const status: PaymentRecord['status'] =
        input.direction === 'request' || input.direction === 'receive'
          ? 'processing'
          : input.confirmed
            ? 'settled'
            : 'pending_approval'
      const record: PaymentRecord = {
        id,
        owner: input.owner,
        environment: input.environment ?? 'live',
        direction: input.direction,
        status,
        partyName: input.partyName.trim(),
        partyPersonSlug: input.partyPersonSlug?.trim() || undefined,
        destinationLabel: input.destinationLabel.trim(),
        purpose: input.purpose.trim(),
        role: input.role,
        amount: { ...input.amount, currency: input.amount.currency.toUpperCase() },
        fee: input.fee ? { ...input.fee, currency: input.fee.currency.toUpperCase() } : undefined,
        receivedMinor:
          status === 'settled' && (input.direction === 'receive' || input.direction === 'request')
            ? input.amount.minor
            : 0,
        sourceWalletId: input.sourceWalletId,
        destinationWalletId: input.destinationWalletId,
        providerRef: status === 'settled' ? `pay_${id.slice(-8)}` : undefined,
        lastEvent: status === 'settled' ? 'Confirmed by owner.' : 'Waiting for confirmation.',
        expectedArrival: input.expectedArrival,
        deadline: input.deadline,
        allowPartial: input.allowPartial,
        repeat: input.repeat,
        createdAt: now,
        updatedAt: now,
      }
      state.payments.push(record)
      return record
    })
  }

  async function confirmPayment(paymentId: string, approve: boolean): Promise<PaymentRecord> {
    return mutate((state) => {
      const payment = state.payments.find((p) => p.id === paymentId)
      if (!payment) throw new MoneyError('Payment not found.', 404)
      const now = nowIso()
      if (!approve) {
        payment.status = 'cancelled'
        payment.lastEvent = 'Cancelled by owner before submission.'
      } else {
        payment.status = 'settled'
        payment.providerRef = payment.providerRef ?? `pay_${randomUUID().slice(0, 8)}`
        payment.lastEvent = 'Confirmed and settled.'
      }
      payment.updatedAt = now
      return payment
    })
  }

  async function recordPaymentReceipt(
    paymentId: string,
    amountMinor: number,
    eventId?: string,
  ): Promise<{ payment: PaymentRecord; deduplicated: boolean }> {
    return mutate((state) => {
      const payment = state.payments.find((p) => p.id === paymentId)
      if (!payment) throw new MoneyError('Payment not found.', 404)
      const now = nowIso()
      if (eventId) {
        const key = dedupeKey('payment-receipt', payment.id, eventId)
        if (state.processedEvents[key]) return { payment, deduplicated: true }
        state.processedEvents[key] = now
      }
      payment.receivedMinor = (payment.receivedMinor ?? 0) + amountMinor
      payment.status = payment.receivedMinor >= payment.amount.minor ? 'settled' : 'partially_paid'
      payment.lastEvent =
        payment.status === 'settled'
          ? 'Verified receipt matched in full.'
          : `Verified partial receipt (${formatMinor({ currency: payment.amount.currency, minor: payment.receivedMinor })} of ${formatMinor(payment.amount)}).`
      payment.updatedAt = now
      return { payment, deduplicated: false }
    })
  }

  async function toggleRepeatPaymentPause(paymentId: string, paused: boolean): Promise<PaymentRecord> {
    return mutate((state) => {
      const payment = state.payments.find((p) => p.id === paymentId)
      if (!payment || !payment.repeat) throw new MoneyError('Recurring payment not found.', 404)
      payment.repeat.paused = paused
      payment.lastEvent = paused
        ? payment.repeat.kind === 'merchant_subscription'
          ? 'Sky reminders paused. Merchant may still renew until merchant confirms cancellation.'
          : 'Sky schedule paused. No further scheduled payments will submit.'
        : 'Schedule resumed.'
      payment.updatedAt = nowIso()
      return payment
    })
  }

  // ── Sales (Listings, Orders, Atomic Stock, Fulfillment, Refunds, Payouts) ──

  async function saveListing(input: {
    id?: string
    owner: AccountOwner
    sellerProfileId?: string
    title: string
    description: string
    price: MinorAmount
    shippingMinor?: number
    availableQty: number
    status?: SaleListing['status']
    deliveryRegions?: string
    dispatchWindow?: string
    returnTerms?: string
    ownedItemId?: string
    agentKey?: string
  }): Promise<SaleListing> {
    return mutate((state) => {
      const now = nowIso()
      if (input.id) {
        const existing = state.listings.find((l) => l.id === input.id)
        if (!existing) throw new MoneyError('Listing not found.', 404)
        Object.assign(existing, {
          title: input.title.trim(),
          description: input.description.trim(),
          price: { ...input.price, currency: input.price.currency.toUpperCase() },
          shippingMinor: input.shippingMinor ?? existing.shippingMinor,
          availableQty: Math.max(0, Math.trunc(input.availableQty)),
          status: input.status ?? existing.status,
          deliveryRegions: input.deliveryRegions ?? existing.deliveryRegions,
          dispatchWindow: input.dispatchWindow ?? existing.dispatchWindow,
          returnTerms: input.returnTerms ?? existing.returnTerms,
          revision: existing.revision + 1,
          updatedAt: now,
        })
        return existing
      }
      const id = allocateReadableId(
        input.title,
        state.listings.map((l) => l.id),
        now,
      )
      const listing: SaleListing = {
        id,
        revision: 1,
        owner: input.owner,
        sellerProfileId: input.sellerProfileId ?? state.sellerProfiles[0]?.id,
        title: input.title.trim(),
        description: input.description.trim(),
        price: { ...input.price, currency: input.price.currency.toUpperCase() },
        shippingMinor: input.shippingMinor ?? 0,
        availableQty: Math.max(0, Math.trunc(input.availableQty)),
        reservedQty: 0,
        status: input.status ?? 'draft',
        deliveryRegions: input.deliveryRegions?.trim() || 'United States',
        dispatchWindow: input.dispatchWindow?.trim() || 'Within 3 business days',
        returnTerms: input.returnTerms?.trim() || '14-day returns',
        ownedItemId: input.ownedItemId,
        agentKey: input.agentKey,
        createdAt: now,
        updatedAt: now,
      }
      state.listings.push(listing)
      return listing
    })
  }

  /** Create a verified sale order with atomic stock reservation so the last item sells once. */
  async function createSaleOrder(input: {
    listingId: string
    buyerName: string
    buyerContact?: string
    quantity?: number
    feeMinor?: number
    reserveHeldMinor?: number
    promisedDispatchDate?: string
    eventId?: string
    environment?: 'live' | 'test'
  }): Promise<{ order: SaleOrder; deduplicated: boolean }> {
    return mutate((state) => {
      const now = nowIso()
      if (input.eventId) {
        const key = dedupeKey('sale-payment', input.listingId, input.eventId)
        const existingId = state.processedEvents[key]
        if (existingId) {
          const existing = state.saleOrders.find((s) => s.id === existingId)
          if (existing) return { order: existing, deduplicated: true }
        }
      }
      const listing = state.listings.find((l) => l.id === input.listingId)
      if (!listing) throw new MoneyError('Listing not found.', 404)
      if (listing.status !== 'published') throw new MoneyError('Publish this listing before accepting orders.', 409)
      const qty = Math.max(1, Math.trunc(input.quantity ?? 1))
      const remainingStock = listing.availableQty - listing.reservedQty
      if (remainingStock < qty) {
        throw new MoneyError(
          `Only ${remainingStock} remaining in stock for “${listing.title}”. Cannot oversell.`,
          409,
          'out_of_stock',
        )
      }
      listing.availableQty -= qty
      if (listing.availableQty === 0) listing.status = 'sold_out'
      listing.updatedAt = now

      const grossMinor = listing.price.minor * qty + listing.shippingMinor
      const feeMinor = input.feeMinor ?? Math.round(grossMinor * 0.033)
      const id = allocateReadableId(
        `${listing.title}-${input.buyerName}`,
        state.saleOrders.map((s) => s.id),
        now,
      )
      const order: SaleOrder = {
        id,
        listingId: listing.id,
        listingRevision: listing.revision,
        listingTitle: listing.title,
        owner: listing.owner,
        environment: input.environment ?? 'test',
        buyerName: input.buyerName.trim(),
        buyerContact: input.buyerContact?.trim() || undefined,
        savedToPeople: false,
        quantity: qty,
        grossMinor,
        feeMinor,
        reserveHeldMinor: input.reserveHeldMinor ?? 0,
        refundedMinor: 0,
        currency: listing.price.currency,
        paymentStatus: 'paid',
        fulfillmentStatus: 'unfulfilled',
        promisedDispatchDate: input.promisedDispatchDate,
        agentKey: listing.agentKey,
        contributors: listing.agentKey
          ? [{ agentKey: listing.agentKey, label: listing.agentKey, role: 'Shop agent' }]
          : [],
        createdAt: now,
        updatedAt: now,
      }
      state.saleOrders.push(order)
      if (listing.ownedItemId) {
        const owned = state.ownedItems.find((i) => i.id === listing.ownedItemId)
        if (owned) {
          owned.status = 'sold'
          owned.updatedAt = now
        }
      }
      if (input.eventId) {
        state.processedEvents[dedupeKey('sale-payment', input.listingId, input.eventId)] = order.id
      }
      return { order, deduplicated: false }
    })
  }

  async function fulfillSaleOrder(
    saleId: string,
    input: { status: SaleOrder['fulfillmentStatus']; trackingNumber?: string; handoffRef?: string },
  ): Promise<SaleOrder> {
    return mutate((state) => {
      const order = state.saleOrders.find((s) => s.id === saleId)
      if (!order) throw new MoneyError('Sale order not found.', 404)
      if (order.handoffRef && input.handoffRef && order.handoffRef === input.handoffRef) {
        return order
      }
      order.fulfillmentStatus = input.status
      if (input.trackingNumber !== undefined) order.trackingNumber = input.trackingNumber.trim() || undefined
      if (input.handoffRef) order.handoffRef = input.handoffRef
      order.updatedAt = nowIso()
      return order
    })
  }

  async function proposeSaleRefund(
    saleId: string,
    input: { amountMinor: number; reason: string; destination?: string; returnReceived?: boolean },
  ): Promise<SaleOrder> {
    return mutate((state) => {
      const order = state.saleOrders.find((s) => s.id === saleId)
      if (!order) throw new MoneyError('Sale order not found.', 404)
      if (order.dispute?.open) {
        throw new MoneyError(
          'An open dispute exists on this sale. Pause and resolve the dispute overlap before issuing a refund.',
          409,
          'dispute_overlap',
        )
      }
      const refundable = order.grossMinor - order.refundedMinor
      if (input.amountMinor <= 0 || input.amountMinor > refundable) {
        throw new MoneyError(
          `Refund exceeds remaining refundable amount (${formatMinor({ currency: order.currency, minor: refundable })}).`,
          400,
        )
      }
      order.pendingRefund = {
        id: randomUUID(),
        amountMinor: input.amountMinor,
        reason: input.reason.trim(),
        destination: input.destination?.trim() || 'Original payment method',
        returnReceived: Boolean(input.returnReceived),
        status: 'needs_approval',
      }
      order.updatedAt = nowIso()
      return order
    })
  }

  async function approveSaleRefund(saleId: string, approve: boolean): Promise<SaleOrder> {
    return mutate((state) => {
      const order = state.saleOrders.find((s) => s.id === saleId)
      if (!order || !order.pendingRefund) throw new MoneyError('Pending refund not found.', 404)
      if (!approve) {
        order.pendingRefund = undefined
        order.updatedAt = nowIso()
        return order
      }
      if (order.dispute?.open) {
        throw new MoneyError('Cannot release refund while a dispute is open on this sale.', 409)
      }
      order.refundedMinor += order.pendingRefund.amountMinor
      order.pendingRefund.status = 'completed'
      if (order.refundedMinor >= order.grossMinor) order.paymentStatus = 'refunded'
      order.updatedAt = nowIso()
      return order
    })
  }

  async function recordSalePayout(input: {
    owner: AccountOwner
    walletId?: string
    destinationLabel: string
    saleOrderIds: string[]
    reserveMinor?: number
    expectedDate?: string
    deposited?: boolean
  }): Promise<SalePayout> {
    return mutate((state) => {
      const now = nowIso()
      const sales = state.saleOrders.filter((s) => input.saleOrderIds.includes(s.id))
      if (sales.length === 0) throw new MoneyError('Select at least one paid sale for this payout.', 400)
      const currency = sales[0]!.currency
      const grossMinor = sales.reduce((acc, s) => acc + s.grossMinor - s.refundedMinor, 0)
      const feeMinor = sales.reduce((acc, s) => acc + s.feeMinor, 0)
      const reserveMinor = input.reserveMinor ?? sales.reduce((acc, s) => acc + s.reserveHeldMinor, 0)
      const netMinor = Math.max(0, grossMinor - feeMinor - reserveMinor)
      const id = allocateReadableId(
        `Payout-${input.destinationLabel}`,
        state.payouts.map((p) => p.id),
        now,
      )
      const payout: SalePayout = {
        id,
        owner: input.owner,
        walletId: input.walletId,
        destinationLabel: input.destinationLabel.trim(),
        status: input.deposited ? 'deposited' : 'pending',
        grossMinor,
        feeMinor,
        reserveMinor,
        netMinor,
        currency,
        expectedDate: input.expectedDate,
        depositedAt: input.deposited ? now : undefined,
        allocations: sales.map((s) => ({
          saleOrderId: s.id,
          amountMinor: Math.max(0, s.grossMinor - s.feeMinor - s.refundedMinor),
        })),
        providerRef: `po_${id.slice(-8)}`,
        createdAt: now,
      }
      state.payouts.push(payout)
      return payout
    })
  }

  async function markPayoutDeposited(payoutId: string): Promise<SalePayout> {
    return mutate((state) => {
      const payout = state.payouts.find((p) => p.id === payoutId)
      if (!payout) throw new MoneyError('Payout not found.', 404)
      payout.status = 'deposited'
      payout.depositedAt = nowIso()
      return payout
    })
  }

  // ── Commitments ───────────────────────────────────────────────────────

  async function listCommitments(): Promise<CommitmentRecord[]> {
    return read((state) => allCommitments(state))
  }

  async function saveCommitment(input: {
    id?: string
    owner: AccountOwner
    group: CommitmentGroup
    kind: CommitmentRecord['kind']
    title: string
    counterparty: string
    personSlug?: string
    agentKey?: string
    status?: CommitmentRecord['status']
    totalMinor?: number
    settledMinor?: number
    currency?: string
    estimated?: boolean
    dueDate?: string
    cancelCutoff?: string
    timezone?: string
    evidenceSummary: string
  }): Promise<CommitmentRecord> {
    return mutate((state) => {
      const now = nowIso()
      if (input.id) {
        const existing = state.commitments.find((c) => c.id === input.id)
        if (!existing) throw new MoneyError('Commitment not found.', 404)
        const totalMinor = input.totalMinor ?? existing.totalMinor
        const settledMinor = input.settledMinor ?? existing.settledMinor ?? 0
        Object.assign(existing, {
          ...input,
          totalMinor,
          settledMinor,
          remainingMinor: totalMinor !== undefined ? Math.max(0, totalMinor - settledMinor) : undefined,
          updatedAt: now,
        })
        return existing
      }
      const id = allocateReadableId(
        input.title,
        state.commitments.map((c) => c.id),
        now,
      )
      const settledMinor = input.settledMinor ?? 0
      const created: CommitmentRecord = {
        id,
        owner: input.owner,
        group: input.group,
        kind: input.kind,
        title: input.title.trim(),
        counterparty: input.counterparty.trim(),
        personSlug: input.personSlug,
        agentKey: input.agentKey,
        status: input.status ?? 'open',
        totalMinor: input.totalMinor,
        settledMinor,
        remainingMinor: input.totalMinor !== undefined ? Math.max(0, input.totalMinor - settledMinor) : undefined,
        currency: input.currency?.toUpperCase(),
        estimated: input.estimated,
        dueDate: input.dueDate,
        cancelCutoff: input.cancelCutoff,
        timezone: input.timezone,
        evidenceSummary: input.evidenceSummary.trim(),
        createdAt: now,
        updatedAt: now,
      }
      state.commitments.push(created)
      return created
    })
  }

  async function applyCommitmentPayment(
    commitmentId: string,
    amountMinor: number,
    eventId?: string,
  ): Promise<{ commitment: CommitmentRecord; deduplicated: boolean }> {
    return mutate((state) => {
      const c = state.commitments.find((item) => item.id === commitmentId)
      if (!c) throw new MoneyError('Commitment not found.', 404)
      const now = nowIso()
      if (eventId) {
        const key = dedupeKey('commitment-pay', c.id, eventId)
        if (state.processedEvents[key]) return { commitment: c, deduplicated: true }
        state.processedEvents[key] = now
      }
      c.settledMinor = (c.settledMinor ?? 0) + amountMinor
      if (c.totalMinor !== undefined) {
        c.remainingMinor = Math.max(0, c.totalMinor - c.settledMinor)
        c.status = c.remainingMinor === 0 ? 'resolved' : 'partially_fulfilled'
      }
      c.updatedAt = now
      return { commitment: c, deduplicated: false }
    })
  }

  // ── Things You Own ────────────────────────────────────────────────────

  async function trackOwnedItemFromOrder(
    orderId: string,
    ownerKind: OwnedItem['ownerKind'] = 'personal',
  ): Promise<OwnedItem> {
    return mutate((state) => {
      const order = state.orders.find((o) => o.id === orderId)
      if (!order) throw new MoneyError('Purchase order not found.', 404)
      if (order.trackedItemId) {
        const existing = state.ownedItems.find((i) => i.id === order.trackedItemId)
        if (existing) return existing
      }
      const now = nowIso()
      const id = allocateReadableId(
        order.item.product,
        state.ownedItems.map((i) => i.id),
        now,
      )
      const item: OwnedItem = {
        id,
        name: order.item.variant ? `${order.item.product} (${order.item.variant})` : order.item.product,
        ownerKind,
        purchaseOrderId: order.id,
        purchaseDate: (order.merchant.confirmedAt ?? order.createdAt).slice(0, 10),
        purchasePrice: { currency: order.pricing.currency, minor: order.pricing.totalMinor },
        seller: order.item.seller,
        accessories: [],
        returnWindowEnd: order.returns.eligibleUntil,
        warrantyUntil: order.warranty.coverageUntil,
        warrantyIssuer: order.warranty.issuer ?? order.item.seller,
        sellable: true,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      }
      state.ownedItems.push(item)
      order.trackedItemId = item.id
      order.updatedAt = now
      return item
    })
  }

  async function saveOwnedItem(input: {
    id?: string
    name: string
    ownerKind: OwnedItem['ownerKind']
    holderName?: string
    holderPersonSlug?: string
    location?: string
    serialNumber?: string
    condition?: string
    accessories?: string[]
    purchaseDate?: string
    purchasePrice?: MinorAmount
    seller?: string
    warrantyUntil?: string
    warrantyIssuer?: string
    lastConfirmedUse?: string
    lastUseSource?: string
    estimatedValueLowMinor?: number
    estimatedValueHighMinor?: number
    estimatedCurrency?: string
    comparableNote?: string
    sellable?: boolean
    transferRestriction?: string
    status?: OwnedItem['status']
    remindAfter?: string
  }): Promise<OwnedItem> {
    return mutate((state) => {
      const now = nowIso()
      if (input.id) {
        const existing = state.ownedItems.find((i) => i.id === input.id)
        if (!existing) throw new MoneyError('Item not found.', 404)
        Object.assign(existing, {
          ...input,
          name: input.name.trim(),
          updatedAt: now,
        })
        return existing
      }
      const id = allocateReadableId(
        input.name,
        state.ownedItems.map((i) => i.id),
        now,
      )
      const created: OwnedItem = {
        id,
        name: input.name.trim(),
        ownerKind: input.ownerKind,
        holderName: input.holderName?.trim() || undefined,
        holderPersonSlug: input.holderPersonSlug?.trim() || undefined,
        location: input.location?.trim() || undefined,
        serialNumber: input.serialNumber?.trim() || undefined,
        condition: input.condition?.trim() || undefined,
        accessories: input.accessories ?? [],
        purchaseDate: input.purchaseDate,
        purchasePrice: input.purchasePrice,
        seller: input.seller?.trim() || undefined,
        warrantyUntil: input.warrantyUntil,
        warrantyIssuer: input.warrantyIssuer?.trim() || undefined,
        lastConfirmedUse: input.lastConfirmedUse,
        lastUseSource: input.lastUseSource,
        estimatedValueLowMinor: input.estimatedValueLowMinor,
        estimatedValueHighMinor: input.estimatedValueHighMinor,
        estimatedCurrency: input.estimatedCurrency?.toUpperCase(),
        comparableNote: input.comparableNote,
        sellable: input.sellable ?? true,
        transferRestriction: input.transferRestriction?.trim() || undefined,
        status: input.status ?? 'active',
        remindAfter: input.remindAfter,
        createdAt: now,
        updatedAt: now,
      }
      state.ownedItems.push(created)
      return created
    })
  }

  async function lendOwnedItem(
    itemId: string,
    input: { borrowerName: string; borrowerPersonSlug?: string; expectedReturn?: string },
  ): Promise<OwnedItem> {
    return mutate((state) => {
      const item = state.ownedItems.find((i) => i.id === itemId)
      if (!item) throw new MoneyError('Item not found.', 404)
      const now = nowIso()
      item.loan = {
        borrowerName: input.borrowerName.trim(),
        borrowerPersonSlug: input.borrowerPersonSlug?.trim() || undefined,
        lentAt: now.slice(0, 10),
        expectedReturn: input.expectedReturn || undefined,
      }
      item.holderName = input.borrowerName.trim()
      item.holderPersonSlug = input.borrowerPersonSlug?.trim() || undefined
      item.updatedAt = now
      return item
    })
  }

  async function returnOwnedItemLoan(itemId: string): Promise<OwnedItem> {
    return mutate((state) => {
      const item = state.ownedItems.find((i) => i.id === itemId)
      if (!item) throw new MoneyError('Item not found.', 404)
      const now = nowIso()
      if (item.loan) item.loan.returnedAt = now.slice(0, 10)
      item.holderName = undefined
      item.holderPersonSlug = undefined
      item.updatedAt = now
      return item
    })
  }

  async function draftListingFromOwnedItem(itemId: string, priceMinor?: number): Promise<SaleListing> {
    return mutate((state) => {
      const item = state.ownedItems.find((i) => i.id === itemId)
      if (!item) throw new MoneyError('Item not found.', 404)
      if (!item.sellable || item.transferRestriction) {
        throw new MoneyError(
          item.transferRestriction || 'This item has transfer restrictions and cannot be listed for sale.',
          409,
        )
      }
      if (item.loan && !item.loan.returnedAt) {
        throw new MoneyError(
          `Currently lent to ${item.loan.borrowerName}. Confirm return before drafting a listing for immediate delivery.`,
          409,
        )
      }
      const now = nowIso()
      const currency = item.estimatedCurrency ?? item.purchasePrice?.currency ?? 'USD'
      const chosenPrice = priceMinor ?? item.estimatedValueLowMinor ?? item.purchasePrice?.minor ?? 0
      const id = allocateReadableId(
        item.name,
        state.listings.map((l) => l.id),
        now,
      )
      // Exclude serial numbers, private receipts, and location metadata from public draft copy by default.
      const listing: SaleListing = {
        id,
        revision: 1,
        owner: item.ownerKind === 'business' ? 'business' : 'personal',
        sellerProfileId: state.sellerProfiles[0]?.id,
        title: item.name,
        description:
          [
            item.condition ? `Condition: ${item.condition}.` : null,
            item.accessories.length ? `Includes: ${item.accessories.join(', ')}.` : null,
          ]
            .filter(Boolean)
            .join(' ') || 'Draft listing prepared from Things You Own. Review terms before publishing.',
        price: { currency, minor: chosenPrice },
        shippingMinor: 0,
        availableQty: 1,
        reservedQty: 0,
        status: 'draft',
        deliveryRegions: 'United States',
        dispatchWindow: 'Within 3 business days',
        returnTerms: 'No returns on private sale',
        ownedItemId: item.id,
        createdAt: now,
        updatedAt: now,
      }
      state.listings.push(listing)
      item.listingId = listing.id
      item.status = 'listed'
      item.updatedAt = now
      return listing
    })
  }

  // ── Cross-Sky Summaries (People, Projects, Needs You, Waiting On) ─────

  async function summaryForPerson(personSlug: string) {
    return read((state) => {
      const slug = personSlug.trim().toLowerCase()
      const addresses = state.deliveryAddresses.filter((a) => a.personSlug.toLowerCase() === slug)
      const gifts = state.orders
        .filter((o) => o.delivery.recipientPersonSlug?.toLowerCase() === slug)
        .map((o) => ({
          id: o.id,
          product: o.item.product,
          seller: o.item.seller,
          totalMinor: o.pricing.totalMinor,
          currency: o.pricing.currency,
          state: o.state,
          href: `/money/purchases/${encodeURIComponent(o.id)}`,
        }))
      const payments = state.payments
        .filter((p) => p.partyPersonSlug?.toLowerCase() === slug)
        .map((p) => ({
          id: p.id,
          direction: p.direction,
          role: p.role ?? (p.direction === 'request' ? 'reimbursement' : 'payment'),
          purpose: p.purpose,
          amount: p.amount,
          receivedMinor: p.receivedMinor ?? 0,
          status: p.status,
          href: `/money/payments/${encodeURIComponent(p.id)}`,
        }))
      const loans = state.ownedItems
        .filter((i) => i.loan && !i.loan.returnedAt && i.loan.borrowerPersonSlug?.toLowerCase() === slug)
        .map((i) => ({
          id: i.id,
          name: i.name,
          lentAt: i.loan!.lentAt,
          expectedReturn: i.loan!.expectedReturn,
          href: `/money/things/${encodeURIComponent(i.id)}`,
        }))
      // Gifts NEVER count as owed by the recipient!
      const openCommitments = allCommitments(state).filter(
        (c) => c.personSlug?.toLowerCase() === slug && c.status !== 'resolved' && c.status !== 'cancelled',
      )
      return { addresses, gifts, payments, loans, openCommitments }
    })
  }

  async function summaryForProject(projectName: string) {
    return read((state) => {
      const target = projectName.trim().toLowerCase()
      const items = state.orders
        .map((o) => {
          const alloc = o.allocations.find((a) => a.projectName.trim().toLowerCase() === target)
          if (!alloc) return null
          return {
            orderId: o.id,
            product: o.item.product,
            seller: o.item.seller,
            state: o.state,
            allocatedMinor: alloc.amountMinor,
            currency: o.pricing.currency,
            refundedMinor: o.returns.receivedRefundMinor,
            reserved: o.reservation.active,
            href: `/money/purchases/${encodeURIComponent(o.id)}`,
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
      return { projectName, items }
    })
  }

  async function agentMetrics(agentKey: string) {
    return read((state) => {
      const now = nowIso()
      const grant = state.agentGrants.find((g) => g.agentKey === agentKey) ?? defaultGrant(agentKey, now)
      const authority = resolveEffectiveAuthority(state, agentKey, now)
      const orders = state.orders.filter((o) => o.source.agentKey === agentKey)
      const confirmedOrders = orders.filter((o) => o.state === 'confirmed')
      const pendingOrders = orders.filter(
        (o) =>
          o.state === 'needs_review' || o.state === 'unconfirmed' || o.state === 'proposed' || o.state === 'quoted',
      )
      const awaitingConfirmationMinor = orders
        .filter((o) => o.reservation.active)
        .reduce((acc, o) => acc + o.reservation.amountMinor, 0)
      const spentMinor = confirmedOrders.reduce(
        (acc, o) => acc + Math.max(0, o.pricing.totalMinor - o.returns.receivedRefundMinor),
        0,
      )

      // Comparable savings with explicit coverage count (never fabricating coverage!).
      const comparableOrders = confirmedOrders.filter((o) => o.pricing.comparableMinor !== undefined)
      const estimatedSavingsMinor = comparableOrders.reduce(
        (acc, o) => acc + ((o.pricing.comparableMinor ?? 0) - o.pricing.totalMinor),
        0,
      )

      const sales = state.saleOrders.filter((s) => s.agentKey === agentKey && s.paymentStatus !== 'reserved')
      const grossSalesMinor = sales.reduce((acc, s) => acc + s.grossMinor, 0)
      const salesCostsMinor = sales.reduce((acc, s) => acc + s.feeMinor + s.refundedMinor, 0)
      const netProceedsMinor = grossSalesMinor - salesCostsMinor
      const saleIds = new Set(sales.map((s) => s.id))
      const depositedMinor = state.payouts
        .filter((p) => p.status === 'deposited')
        .reduce(
          (acc, p) =>
            acc + p.allocations.filter((a) => saleIds.has(a.saleOrderId)).reduce((sub, a) => sub + a.amountMinor, 0),
          0,
        )
      const pendingPayoutMinor = Math.max(0, netProceedsMinor - depositedMinor)

      const commitments = allCommitments(state).filter(
        (c) => c.agentKey === agentKey && c.status !== 'resolved' && c.status !== 'cancelled',
      )

      return {
        agentKey,
        grant,
        authority,
        purchasing: {
          completedCount: confirmedOrders.length,
          proposedCount: orders.length,
          spentMinor,
          awaitingConfirmationMinor,
          comparableCoverageCount: comparableOrders.length,
          estimatedSavingsMinor: comparableOrders.length > 0 ? estimatedSavingsMinor : null,
          currency: authority.currency,
        },
        selling: {
          orderCount: sales.length,
          grossSalesMinor,
          costsMinor: salesCostsMinor,
          netProceedsMinor,
          depositedMinor,
          pendingPayoutMinor,
          currency: sales[0]?.currency ?? authority.currency,
        },
        pendingDecisionsCount: orders.filter(orderNeedsOwnerDecision).length,
        commitments,
        orders: [...orders].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        sales: [...sales].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      }
    })
  }

  return {
    stateFile,
    read,
    mutate,
    overview,
    settingsSummary,
    createWallet,
    syncPrivacySources,
    disconnectPrivacyWallets,
    toggleWalletPause,
    switchProfileMethod,
    savePurchasingProfile,
    deletePurchasingProfile,
    saveBillingProfile,
    deleteBillingProfile,
    saveDeliveryAddress,
    deleteDeliveryAddress,
    saveSellerProfile,
    setGlobalPause,
    getAgentGrant,
    saveAgentGrant,
    previewAgentPause,
    simulateAgentRules,
    cards: agentCards(read, mutate, nowIso, options.privacy),
    proposePurchase,
    quoteOrder,
    submitPurchase,
    declineOrder,
    checkOrderStatus,
    updateOrderDelivery,
    recordOrderRefund,
    saveOrderAllocations,
    createPayment,
    confirmPayment,
    recordPaymentReceipt,
    toggleRepeatPaymentPause,
    saveListing,
    createSaleOrder,
    fulfillSaleOrder,
    proposeSaleRefund,
    approveSaleRefund,
    recordSalePayout,
    markPayoutDeposited,
    listCommitments,
    saveCommitment,
    applyCommitmentPayment,
    trackOwnedItemFromOrder,
    saveOwnedItem,
    lendOwnedItem,
    returnOwnedItemLoan,
    draftListingFromOwnedItem,
    summaryForPerson,
    summaryForProject,
    agentMetrics,
    privacy: options.privacy,
  }
}

export type MoneyStore = ReturnType<typeof createMoneyStore>
