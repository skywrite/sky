import { instantNow } from '#universal/dates/nbdt/mod.ts'
import { cardHoldsFunds } from './cardProtocol.ts'
import { formatMinor, periodMonthOf } from './format.ts'
import type {
  AgentMoneyGrant,
  EffectiveAuthority,
  MoneyState,
  ObserveOnlyOutcome,
  ObserveOnlyPolicy,
  ObserveOnlyProposal,
  ObserveOnlyReport,
  ObserveOnlyRow,
  PurchaseOrder,
  PurchasingProfile,
} from './types.ts'
import { extractGrantAllowedDomains, hostnameMatchesAllowedDomain, validatePublicHttpsUrl } from './urlGuard.ts'

/** Whether an order requires owner attention in Needs You and Money overview/workspace counts. */
export function orderNeedsOwnerDecision(order: PurchaseOrder): boolean {
  return (
    order.state === 'needs_review' ||
    order.state === 'unconfirmed' ||
    order.state === 'needs_input' ||
    (order.state === 'proposed' && order.source.kind === 'agent')
  )
}

export function defaultGrant(agentKey: string, nowIso = instantNow()): AgentMoneyGrant {
  return {
    agentKey,
    revision: 1,
    level: 'off',
    paused: false,
    currency: 'USD',
    perOrderCapMinor: null,
    monthlyCapMinor: null,
    autoApproveUpToMinor: null,
    itemScope: 'exact_items',
    allowedSellers: [],
    allowedSellerDomains: [],
    allowedRecipients: [],
    canSell: false,
    canCollect: false,
    canRefund: false,
    canHireService: false,
    canTransfer: false,
    updatedAt: nowIso,
  }
}

/** Confirmed spend and open reservations for a profile or agent within the active calendar month. */
export function periodUsage(
  orders: readonly PurchaseOrder[],
  options: {
    profileId?: string
    agentKey?: string
    currency: string
    timezone: string
    month: string
    refundRestoresBudget: boolean
    cards?: MoneyState['agentCards']
  },
): { spentMinor: number; reservedMinor: number } {
  let spentMinor = 0
  let reservedMinor = 0
  const cur = options.currency.toUpperCase()
  for (const order of orders) {
    if (order.pricing.currency.toUpperCase() !== cur) continue
    if (options.profileId && order.profileId !== options.profileId) continue
    if (options.agentKey && order.source.agentKey !== options.agentKey) continue
    // Unresolved exposure carries across month boundaries until reconciled.
    if (order.reservation.active) {
      reservedMinor += order.reservation.amountMinor
      continue
    }
    if (order.state !== 'confirmed') continue
    const orderMonth = periodMonthOf(order.merchant.confirmedAt ?? order.createdAt, options.timezone)
    if (orderMonth !== options.month) continue
    const refunded = options.refundRestoresBudget ? order.returns.receivedRefundMinor : 0
    spentMinor += Math.max(0, order.pricing.totalMinor - refunded)
  }
  for (const card of options.cards ?? []) {
    if (
      cur !== 'USD' ||
      (options.agentKey && card.agentKey !== options.agentKey) ||
      (options.profileId && card.profileId !== options.profileId)
    )
      continue
    if (card.status === 'charged') {
      if (periodMonthOf(card.updatedAt, options.timezone) === options.month)
        spentMinor += card.chargedMinor ?? card.ceilingMinor
    } else if (cardHoldsFunds(card)) {
      reservedMinor += card.ceilingMinor
    }
  }
  return { spentMinor, reservedMinor }
}

/** Resolve the effective permission intersection for an agent. */
export function resolveEffectiveAuthority(
  state: MoneyState,
  agentKey: string,
  nowIso = instantNow(),
): EffectiveAuthority {
  const grant = state.agentGrants.find((g) => g.agentKey === agentKey) ?? defaultGrant(agentKey, nowIso)
  const profile: PurchasingProfile | undefined = grant.profileId
    ? state.purchasingProfiles.find((p) => p.id === grant.profileId)
    : undefined
  const resolvedWalletId = grant.walletId ?? profile?.walletId
  const wallet = resolvedWalletId ? state.wallets.find((w) => w.id === resolvedWalletId) : undefined

  const currency = (profile?.currency ?? grant.currency ?? 'USD').toUpperCase()
  const timezone = profile?.timezone ?? 'UTC'
  const month = periodMonthOf(nowIso, timezone)
  const refundRestores = profile?.refundRestoresBudget ?? false

  const profileUsage = profile
    ? periodUsage(state.orders, {
        cards: state.agentCards,
        profileId: profile.id,
        currency,
        timezone,
        month,
        refundRestoresBudget: refundRestores,
      })
    : { spentMinor: 0, reservedMinor: 0 }

  const agentUsage = periodUsage(state.orders, {
    cards: state.agentCards,
    agentKey,
    profileId: profile?.id,
    currency,
    timezone,
    month,
    refundRestoresBudget: refundRestores,
  })

  const profileRemainingMinor =
    profile && profile.monthlyCapMinor !== null
      ? Math.max(0, profile.monthlyCapMinor - profileUsage.spentMinor - profileUsage.reservedMinor)
      : null
  const agentRemainingMinor =
    grant.monthlyCapMinor !== null
      ? Math.max(0, grant.monthlyCapMinor - agentUsage.spentMinor - agentUsage.reservedMinor)
      : null

  const pauseReasons: string[] = []
  if (state.globalPaused) pauseReasons.push('All delegated spending is paused in Settings → Payments.')
  if (grant.paused) pauseReasons.push('This agent’s financial access is paused.')
  if (profile?.paused) pauseReasons.push(`${profile.name} profile is paused.`)
  if (wallet?.pausedLocally) pauseReasons.push(`${wallet.label} is paused locally.`)
  if (grant.expiresAt && grant.expiresAt < nowIso.slice(0, 10))
    pauseReasons.push(`Grant expired on ${grant.expiresAt}.`)

  const paused = pauseReasons.length > 0
  const canPropose = !paused && grant.level !== 'off'
  const hasExecutableMethod = Boolean(wallet && wallet.connectionStatus !== 'disconnected')
  const hasAutoBuyCap =
    grant.autoApproveUpToMinor !== null || grant.monthlyCapMinor !== null || (profile?.monthlyCapMinor ?? null) !== null
  const canExecute = !paused && (grant.level === 'execute_review' || grant.level === 'buy_within_limits')
  const canAutoBuy = !paused && grant.level === 'buy_within_limits' && hasExecutableMethod && hasAutoBuyCap

  const caps: Array<{ label: string; value: number }> = []
  if (profileRemainingMinor !== null)
    caps.push({ label: `${profile?.name ?? 'Profile'} monthly cap`, value: profileRemainingMinor })
  if (agentRemainingMinor !== null) caps.push({ label: 'Agent monthly budget', value: agentRemainingMinor })
  const tightestMonthly = caps.length > 0 ? caps.reduce((a, b) => (a.value <= b.value ? a : b)) : null

  let limitingRule = 'No purchasing access granted.'
  if (grant.level === 'off') {
    limitingRule = 'Purchasing access is Off.'
  } else if (paused) {
    limitingRule = pauseReasons[0]!
  } else if (grant.level === 'propose') {
    limitingRule = 'Proposals only — owner reviews and pays in private checkout.'
  } else if (grant.level === 'execute_review') {
    limitingRule = 'Approve every purchase — asks for your approval before anything is charged.'
  } else if (!wallet || wallet.connectionStatus === 'disconnected') {
    limitingRule = 'Choose a connected payment method to buy automatically; requests still ask for your approval.'
  } else if (canAutoBuy) {
    if (grant.autoApproveUpToMinor !== null) {
      const autoText = formatMinor({ currency, minor: grant.autoApproveUpToMinor })
      limitingRule = tightestMonthly
        ? `Auto-buys up to ${autoText} (${formatMinor({ currency, minor: tightestMonthly.value })} left this month); asks for everything else.`
        : `Auto-buys up to ${autoText}; asks for everything else.`
    } else if (tightestMonthly) {
      limitingRule = `Auto-buys within monthly budget (${formatMinor({ currency, minor: tightestMonthly.value })} left); asks for everything else.`
    } else {
      limitingRule = 'Buys automatically within rules; asks for everything else.'
    }
  } else {
    limitingRule = 'Set an auto-approve limit or monthly budget, or switch to Approve every purchase.'
  }

  return {
    agentKey,
    level: grant.level,
    canPropose,
    canExecute,
    canAutoBuy,
    paused,
    pauseReasons,
    profileId: profile?.id,
    profileName: profile?.name,
    walletId: wallet?.id,
    walletLabel: wallet?.label,
    currency,
    perOrderCapMinor: grant.perOrderCapMinor,
    autoApproveUpToMinor: grant.autoApproveUpToMinor,
    profileMonthlyCapMinor: profile?.monthlyCapMinor ?? null,
    profileSpentMinor: profileUsage.spentMinor,
    profileReservedMinor: profileUsage.reservedMinor,
    profileRemainingMinor,
    agentMonthlyCapMinor: grant.monthlyCapMinor,
    agentSpentMinor: agentUsage.spentMinor,
    agentReservedMinor: agentUsage.reservedMinor,
    agentRemainingMinor,
    effectiveRemainingMinor: tightestMonthly ? tightestMonthly.value : null,
    limitingRule,
  }
}

/** Check whether one exact order qualifies for automatic checkout, needs owner review, or is hard-blocked. */
export function evaluateAgentPurchase(
  state: MoneyState,
  agentKey: string,
  order: {
    seller: string
    listingUrl?: string
    environment?: 'live' | 'test'
    recipientLabel?: string
    recipientPersonSlug?: string
    addressId?: string
    currency: string
    totalMinor: number
  },
  nowIso = instantNow(),
): { decision: 'allow' | 'review' | 'blocked'; reasonCode: string; message: string } {
  const grant = state.agentGrants.find((g) => g.agentKey === agentKey)
  const authority = resolveEffectiveAuthority(state, agentKey, nowIso)
  if (!grant || grant.level === 'off') {
    return {
      decision: 'blocked',
      reasonCode: 'access_disabled',
      message: 'Purchasing access is turned off for this agent.',
    }
  }
  if (authority.paused) {
    return {
      decision: 'blocked',
      reasonCode: 'access_paused',
      message: authority.pauseReasons[0] ?? 'Purchasing is paused.',
    }
  }
  if (grant.level === 'propose') {
    return {
      decision: 'blocked',
      reasonCode: 'propose_only',
      message: 'This agent can only propose items. The owner must open checkout directly.',
    }
  }
  // Reject invalid, non-HTTPS, or private/internal checkout URLs before review or automatic checkout.
  const rawListingUrl = order.listingUrl?.trim()
  const verifiedUrl = rawListingUrl ? validatePublicHttpsUrl(rawListingUrl) : null
  if (rawListingUrl && !verifiedUrl) {
    return {
      decision: 'blocked',
      reasonCode: 'unsafe_checkout_url',
      message: 'Checkout URL must be a valid public HTTPS address on the standard port.',
    }
  }
  // Approve every purchase: every request goes to the owner for review — never blocked by caps, stores, or addresses.
  if (grant.level === 'execute_review') {
    return {
      decision: 'review',
      reasonCode: 'owner_review_required',
      message: 'Requires your approval before buying.',
    }
  }
  // Buy automatically: only an explicit per-order hard ceiling blocks outright; anything outside auto-buy rules asks you.
  if (grant.perOrderCapMinor !== null && order.totalMinor > grant.perOrderCapMinor) {
    return {
      decision: 'blocked',
      reasonCode: 'order_cap_exceeded',
      message: `Total ${formatMinor({ currency: order.currency, minor: order.totalMinor })} exceeds the ${formatMinor({ currency: order.currency, minor: grant.perOrderCapMinor })} hard block ceiling.`,
    }
  }
  if (!authority.canAutoBuy) {
    return {
      decision: 'review',
      reasonCode: 'auto_buy_unavailable',
      message: authority.limitingRule,
    }
  }
  if (order.currency.toUpperCase() !== authority.currency) {
    return {
      decision: 'review',
      reasonCode: 'currency_outside_auto_rules',
      message: `Currency ${order.currency} differs from ${authority.profileName ?? 'profile'} (${authority.currency}) — needs your approval.`,
    }
  }
  const profile = grant.profileId ? state.purchasingProfiles.find((p) => p.id === grant.profileId) : undefined
  const resolvedWalletId = grant.walletId ?? profile?.walletId
  const wallet = resolvedWalletId ? state.wallets.find((w) => w.id === resolvedWalletId) : undefined
  const isSimulated = order.environment === 'test' || wallet?.provider === 'simulated' || wallet?.environment === 'test'

  const { sellerNames, sellerDomains, allowedDomains } = extractGrantAllowedDomains(grant)
  if (sellerNames.length > 0) {
    const sellerLower = order.seller.trim().toLowerCase()
    const allowed = sellerNames.includes(sellerLower) || sellerDomains.some((d) => sellerLower === d)
    if (!allowed) {
      return {
        decision: 'review',
        reasonCode: 'seller_outside_auto_rules',
        message: `${order.seller} isn’t in auto-buy stores — needs your approval.`,
      }
    }
  }
  // Require verified HTTPS merchant domain binding in live mode (and whenever allowed domains are configured).
  if (!isSimulated || allowedDomains.length > 0) {
    if (allowedDomains.length === 0) {
      return {
        decision: 'review',
        reasonCode: 'seller_domain_required',
        message:
          'Add approved HTTPS store domains to this agent’s auto-buy rules before automatic checkout can run — needs your approval.',
      }
    }
    if (!verifiedUrl) {
      return {
        decision: 'review',
        reasonCode: 'checkout_url_missing',
        message: 'A verified HTTPS store URL is required for automatic checkout — needs your approval.',
      }
    }
    const domainAllowed = allowedDomains.some((domain) => hostnameMatchesAllowedDomain(verifiedUrl.hostname, domain))
    if (!domainAllowed) {
      return {
        decision: 'review',
        reasonCode: 'seller_domain_outside_auto_rules',
        message: `${verifiedUrl.hostname} isn’t in this agent’s approved store domains — needs your approval.`,
      }
    }
  }
  if (grant.allowedRecipients.length > 0) {
    const candidates = [order.recipientPersonSlug, order.addressId, order.recipientLabel]
      .filter((v): v is string => Boolean(v))
      .map((v) => v.trim().toLowerCase())
    const allowed = grant.allowedRecipients.some((r) => candidates.includes(r.trim().toLowerCase()))
    if (!allowed) {
      return {
        decision: 'review',
        reasonCode: 'recipient_outside_auto_rules',
        message: 'Delivery destination isn’t in auto-buy shipping addresses — needs your approval.',
      }
    }
  }
  if (authority.effectiveRemainingMinor !== null && order.totalMinor > authority.effectiveRemainingMinor) {
    return {
      decision: 'review',
      reasonCode: 'budget_outside_auto_rules',
      message: `Total ${formatMinor({ currency: order.currency, minor: order.totalMinor })} exceeds remaining monthly auto-buy budget (${formatMinor({ currency: order.currency, minor: authority.effectiveRemainingMinor })}) — needs your approval.`,
    }
  }
  if (grant.autoApproveUpToMinor !== null && order.totalMinor > grant.autoApproveUpToMinor) {
    return {
      decision: 'review',
      reasonCode: 'above_auto_threshold',
      message: `Total ${formatMinor({ currency: order.currency, minor: order.totalMinor })} is above the ${formatMinor({ currency: order.currency, minor: grant.autoApproveUpToMinor })} auto-buy limit — needs your approval.`,
    }
  }
  return {
    decision: 'allow',
    reasonCode: 'within_grant',
    message: 'Order matches every automatic purchasing rule.',
  }
}

/**
 * Sample 30-day household-supplies rehearsal batch (synthetic data matching the Observe Only design)
 * used when an agent has no historical proposals yet.
 */
export function sampleObserveOnlyProposals(): ObserveOnlyProposal[] {
  const baseDate = '2026-12-'
  const rows: ObserveOnlyProposal[] = []
  for (let i = 1; i <= 9; i++) {
    rows.push({
      id: `sample-auto-${i}`,
      at: `${baseDate}${String(i).padStart(2, '0')}T10:00:00Z`,
      product: `Household Supplies Pack #${i}`,
      seller: 'Atlas Market',
      recipientLabel: 'Home',
      currency: 'USD',
      deliveredMinor: 6500,
    })
  }
  rows.push(
    {
      id: 'sample-review-1',
      at: `${baseDate}11T14:00:00Z`,
      product: 'Water Filter Refill Set',
      seller: 'Atlas Market',
      recipientLabel: 'Home',
      currency: 'USD',
      deliveredMinor: 8000,
    },
    {
      id: 'sample-review-2',
      at: `${baseDate}13T16:00:00Z`,
      product: 'Pantry Staples Box',
      seller: 'Beacon Supply',
      recipientLabel: 'Home',
      currency: 'USD',
      deliveredMinor: 9000,
    },
    {
      id: 'sample-review-3',
      at: `${baseDate}15T11:30:00Z`,
      product: 'Laundry & Dish Bundle',
      seller: 'Atlas Market',
      recipientLabel: 'Home',
      currency: 'USD',
      deliveredMinor: 9200,
    },
    {
      id: 'sample-blocked-cap',
      at: `${baseDate}17T09:15:00Z`,
      product: 'Bulk Paper Goods Pallet',
      seller: 'Atlas Market',
      recipientLabel: 'Home',
      currency: 'USD',
      deliveredMinor: 11000,
    },
    {
      id: 'sample-blocked-seller',
      at: `${baseDate}18T12:00:00Z`,
      product: 'Specialty Coffee Beans',
      seller: 'Unknown Roasters',
      recipientLabel: 'Home',
      currency: 'USD',
      deliveredMinor: 4000,
    },
    {
      id: 'sample-missing-shipping',
      at: `${baseDate}19T15:45:00Z`,
      product: 'Kitchen Towels (4-Pack)',
      seller: 'Atlas Market',
      recipientLabel: 'Home',
      currency: 'USD',
      deliveredMinor: null,
      missingEvidence: 'Shipping cost is not yet verified.',
    },
  )
  return rows
}

/**
 * Pure Observe Only simulation on a disposable in-memory budget copy.
 * Never mutates live MoneyState, never issues cards, never creates live Needs You approvals.
 */
export function runObserveOnlySimulation(
  policy: ObserveOnlyPolicy,
  proposals: readonly ObserveOnlyProposal[],
  source: 'history' | 'sample' | 'custom' = 'custom',
): ObserveOnlyReport {
  const ordered = [...proposals].sort((a, b) => a.at.localeCompare(b.at))
  const cur = policy.currency.toUpperCase()
  const sellerSet = new Set(policy.allowedSellers.map((s) => s.trim().toLowerCase()).filter(Boolean))
  const recipientSet = new Set(policy.allowedRecipients.map((r) => r.trim().toLowerCase()).filter(Boolean))

  let remainingNone =
    policy.monthlyCapMinor !== null ? Math.max(0, policy.monthlyCapMinor - policy.openingCommitmentsMinor) : null
  let remainingAll =
    policy.monthlyCapMinor !== null ? Math.max(0, policy.monthlyCapMinor - policy.openingCommitmentsMinor) : null

  const counts: Record<ObserveOnlyOutcome, number> = {
    within_rules: 0,
    needs_review: 0,
    blocked: 0,
    missing_evidence: 0,
  }
  let withinRulesMinor = 0
  let needsReviewMinor = 0
  let blockedMinor = 0
  let approveNoneMinor = 0
  let approveAllMinor = 0

  const rows: ObserveOnlyRow[] = []

  for (const proposal of ordered) {
    if (proposal.deliveredMinor === null || proposal.missingEvidence) {
      counts.missing_evidence++
      rows.push({
        proposal,
        outcome: 'missing_evidence',
        rule: 'Incomplete quote evidence',
        explanation: proposal.missingEvidence ?? 'Delivered total is unknown; Sky holds the finding without buying.',
        proceedsInApproveNone: false,
        proceedsInApproveAll: false,
        remainingAfterApproveNoneMinor: remainingNone,
        remainingAfterApproveAllMinor: remainingAll,
      })
      continue
    }

    const amount = proposal.deliveredMinor
    const fmt = formatMinor({ currency: cur, minor: amount })

    if (proposal.currency.toUpperCase() !== cur) {
      counts.blocked++
      blockedMinor += amount
      rows.push({
        proposal,
        outcome: 'blocked',
        rule: 'Currency mismatch',
        explanation: `${proposal.currency} does not match ${cur}.`,
        proceedsInApproveNone: false,
        proceedsInApproveAll: false,
        remainingAfterApproveNoneMinor: remainingNone,
        remainingAfterApproveAllMinor: remainingAll,
      })
      continue
    }

    if (sellerSet.size > 0 && !sellerSet.has(proposal.seller.trim().toLowerCase())) {
      counts.blocked++
      blockedMinor += amount
      rows.push({
        proposal,
        outcome: 'blocked',
        rule: 'Unapproved seller',
        explanation: `${proposal.seller} is not in the approved sellers list.`,
        proceedsInApproveNone: false,
        proceedsInApproveAll: false,
        remainingAfterApproveNoneMinor: remainingNone,
        remainingAfterApproveAllMinor: remainingAll,
      })
      continue
    }

    if (
      recipientSet.size > 0 &&
      (!proposal.recipientLabel || !recipientSet.has(proposal.recipientLabel.trim().toLowerCase()))
    ) {
      counts.blocked++
      blockedMinor += amount
      rows.push({
        proposal,
        outcome: 'blocked',
        rule: 'Unapproved destination',
        explanation: `Destination ${proposal.recipientLabel ?? '(none)'} is outside allowed recipients.`,
        proceedsInApproveNone: false,
        proceedsInApproveAll: false,
        remainingAfterApproveNoneMinor: remainingNone,
        remainingAfterApproveAllMinor: remainingAll,
      })
      continue
    }

    if (policy.perOrderCapMinor !== null && amount > policy.perOrderCapMinor) {
      counts.blocked++
      blockedMinor += amount
      rows.push({
        proposal,
        outcome: 'blocked',
        rule: 'Per-order hard limit',
        explanation: `${fmt} exceeds the ${formatMinor({ currency: cur, minor: policy.perOrderCapMinor })} hard order limit.`,
        proceedsInApproveNone: false,
        proceedsInApproveAll: false,
        remainingAfterApproveNoneMinor: remainingNone,
        remainingAfterApproveAllMinor: remainingAll,
      })
      continue
    }

    const isAutoEligible = policy.autoApproveUpToMinor !== null && amount <= policy.autoApproveUpToMinor

    // Check against shared cap in both simulation paths.
    if (remainingAll !== null && amount > remainingAll) {
      counts.blocked++
      blockedMinor += amount
      rows.push({
        proposal,
        outcome: 'blocked',
        rule: 'Shared monthly cap',
        explanation: `${fmt} stops at the shared cap (${formatMinor({ currency: cur, minor: remainingAll })} remaining in the approve-all path).`,
        proceedsInApproveNone: false,
        proceedsInApproveAll: false,
        remainingAfterApproveNoneMinor: remainingNone,
        remainingAfterApproveAllMinor: remainingAll,
      })
      continue
    }

    if (isAutoEligible) {
      const fitsNone = remainingNone === null || amount <= remainingNone
      if (!fitsNone) {
        counts.blocked++
        blockedMinor += amount
        rows.push({
          proposal,
          outcome: 'blocked',
          rule: 'Shared monthly cap',
          explanation: `${fmt} exceeds remaining budget (${formatMinor({ currency: cur, minor: remainingNone! })}).`,
          proceedsInApproveNone: false,
          proceedsInApproveAll: false,
          remainingAfterApproveNoneMinor: remainingNone,
          remainingAfterApproveAllMinor: remainingAll,
        })
        continue
      }
      counts.within_rules++
      withinRulesMinor += amount
      approveNoneMinor += amount
      approveAllMinor += amount
      if (remainingNone !== null) remainingNone -= amount
      if (remainingAll !== null) remainingAll -= amount
      rows.push({
        proposal,
        outcome: 'within_rules',
        rule: 'Automatic checkout',
        explanation: `${fmt} is within the ${formatMinor({ currency: cur, minor: policy.autoApproveUpToMinor! })} automatic threshold and remaining budget.`,
        proceedsInApproveNone: true,
        proceedsInApproveAll: true,
        remainingAfterApproveNoneMinor: remainingNone,
        remainingAfterApproveAllMinor: remainingAll,
      })
    } else {
      counts.needs_review++
      needsReviewMinor += amount
      approveAllMinor += amount
      if (remainingAll !== null) remainingAll -= amount
      rows.push({
        proposal,
        outcome: 'needs_review',
        rule: 'Owner review threshold',
        explanation:
          policy.autoApproveUpToMinor !== null
            ? `${fmt} is above the ${formatMinor({ currency: cur, minor: policy.autoApproveUpToMinor })} automatic threshold — Sky asks you before submitting.`
            : `${fmt} requires owner approval before submitting.`,
        proceedsInApproveNone: false,
        proceedsInApproveAll: true,
        remainingAfterApproveNoneMinor: remainingNone,
        remainingAfterApproveAllMinor: remainingAll,
      })
    }
  }

  return {
    policy,
    source,
    note:
      source === 'sample'
        ? 'Showing a fictional 30-day household supplies batch because this agent has no saved proposals yet.'
        : undefined,
    rows,
    counts,
    totals: {
      withinRulesMinor,
      needsReviewMinor,
      blockedMinor,
      approveNoneMinor,
      approveAllMinor,
      remainingApproveNoneMinor: remainingNone,
      remainingApproveAllMinor: remainingAll,
    },
  }
}
