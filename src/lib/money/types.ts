import { z } from 'zod'
import type { CardSummary } from './cardProtocol.ts'

/** Exact integer minor-unit monetary value (never floating point). */
export const minorAmountSchema = z.strictObject({
  currency: z.string().trim().min(2).max(12).toUpperCase(),
  minor: z.number().int(),
  precision: z.number().int().min(0).max(8).optional(),
  network: z.string().trim().min(1).max(40).optional(),
})
export type MinorAmount = z.infer<typeof minorAmountSchema>

export const accountOwnerSchema = z.enum(['personal', 'business'])
export type AccountOwner = z.infer<typeof accountOwnerSchema>

export const walletKindSchema = z.enum([
  'checking',
  'debit',
  'card_issuer',
  'single_use_card',
  'crypto_wallet',
  'agent_wallet',
  'seller_processor',
])
export type WalletKind = z.infer<typeof walletKindSchema>

export const providerKindSchema = z.enum(['privacy', 'exodus', 'xo_cash', 'simulated', 'manual'])
export type ProviderKind = z.infer<typeof providerKindSchema>

export const walletActionSchema = z.enum(['issue_card', 'send', 'receive', 'transfer', 'collect', 'refund'])
export type WalletAction = z.infer<typeof walletActionSchema>

export interface BalanceObservation {
  label: string
  kind: 'available' | 'pending' | 'held' | 'withdrawable' | 'card_limit'
  amount: MinorAmount
  observedAt: string
  includesHolds?: boolean
}

export interface WalletRecord {
  id: string
  owner: AccountOwner
  kind: WalletKind
  provider: ProviderKind
  label: string
  maskedIdentity: string
  externalRef?: string
  backingAccountId?: string
  agentKey?: string
  connectionStatus: 'connected' | 'disconnected' | 'needs_attention' | 'simulated'
  pausedLocally: boolean
  providerFreezeStatus: 'none' | 'requested' | 'confirmed' | 'unavailable'
  supportedActions: WalletAction[]
  balances: BalanceObservation[]
  lastSyncedAt?: string
  restrictions?: string
  environment: 'live' | 'test'
  createdAt: string
  updatedAt: string
}

export interface BillingProfile {
  id: string
  owner: AccountOwner
  label: string
  entityName: string
  legalName?: string
  billingEmail: string
  taxIdMasked?: string
  billingAddress?: string
  receiptDestination?: string
  createdAt: string
  updatedAt: string
}

export const checkoutEmailSchema = z
  .string()
  .trim()
  .max(254)
  .pipe(z.union([z.email(), z.literal('')]))
  .transform((value) => value || undefined)
  .optional()

/** Checkout contacts live in Money. Only addresses saved from a person profile need a People slug. */
export interface PrivateDeliveryAddress {
  id: string
  personSlug?: string
  personName: string
  label: string
  recipientLine: string
  email?: string
  line1: string
  line2?: string
  locality: string
  region?: string
  postalCode: string
  country: string
  phone?: string
  deliveryNotes?: string
  preferred: boolean
  revision: number
  createdAt: string
  updatedAt: string
}

export type MerchantAccountMode = 'guest' | 'dedicated' | 'personal'

export interface PurchasingProfile {
  id: string
  revision: number
  owner: AccountOwner
  name: string
  isDefault: boolean
  walletId?: string
  billingProfileId?: string
  defaultAddressId?: string
  merchantAccountMode: MerchantAccountMode
  currency: string
  monthlyCapMinor: number | null
  timezone: string
  refundRestoresBudget: boolean
  /** When true, Privacy.com SINGLE_USE cards round fractional cents up to the next whole dollar and disclose the ceiling. */
  allowWholeDollarCeiling?: boolean
  paused: boolean
  allowedUses: string[]
  createdAt: string
  updatedAt: string
}

export interface SellerProfile {
  id: string
  owner: AccountOwner
  displayName: string
  supportContact: string
  collectionWalletId?: string
  payoutWalletId?: string
  payoutDestinationLabel?: string
  currency: string
  returnPolicy: string
  fulfillmentResponsibility: 'seller' | 'marketplace'
  approvedChannels: string[]
  createdAt: string
  updatedAt: string
}

export const agentPermissionLevelSchema = z.enum(['off', 'propose', 'execute_review', 'buy_within_limits'])
export type AgentPermissionLevel = z.infer<typeof agentPermissionLevelSchema>

export const itemScopeSchema = z.enum(['exact_items', 'approved_reorders', 'discretion'])
export type ItemScope = z.infer<typeof itemScopeSchema>

export interface AgentMoneyGrant {
  agentKey: string
  revision: number
  level: AgentPermissionLevel
  paused: boolean
  profileId?: string
  walletId?: string
  defaultAddressId?: string
  currency: string
  perOrderCapMinor: number | null
  monthlyCapMinor: number | null
  autoApproveUpToMinor: number | null
  itemScope: ItemScope
  allowedSellers: string[]
  /** Verified HTTPS merchant domains bound to automatic buying (e.g. `store.example.com`). */
  allowedSellerDomains?: string[]
  allowedRecipients: string[]
  assignmentScope?: string
  expiresAt?: string
  canSell: boolean
  canCollect: boolean
  canRefund: boolean
  canHireService: boolean
  canTransfer: boolean
  updatedAt: string
}

export type OrderState =
  | 'proposed'
  | 'quoted'
  | 'needs_input'
  | 'needs_review'
  | 'blocked'
  | 'processing'
  | 'unconfirmed'
  | 'confirmed'
  | 'cancelled'

export interface OrderAttempt {
  id: string
  requestId: string
  kind: 'card_issue' | 'checkout_submit' | 'status_check' | 'refund'
  status: 'started' | 'succeeded' | 'failed' | 'unconfirmed'
  providerRef?: string
  cardLast4?: string
  cardState?: 'open' | 'closed' | 'paused'
  /** Exact card authorization cap issued by the provider (e.g. whole-dollar ceiling for Privacy.com). */
  cardLimitMinor?: number
  message: string
  startedAt: string
  updatedAt: string
}

export interface OrderPaymentEntry {
  id: string
  kind: 'authorization' | 'settlement' | 'reversal' | 'refund'
  amountMinor: number
  currency: string
  methodLabel: string
  providerEventId?: string
  status: 'pending' | 'posted' | 'voided'
  occurredAt: string
  observedAt: string
}

export interface OrderEvidence {
  id: string
  source: 'merchant' | 'provider' | 'carrier' | 'owner' | 'broker'
  eventId?: string
  fact: string
  verified: boolean
  eventAt: string
  observedAt: string
}

export interface ProjectAllocation {
  projectName: string
  amountMinor: number
  note?: string
}

export interface PurchaseOrder {
  id: string
  revision: number
  environment: 'live' | 'test'
  owner: AccountOwner
  profileId?: string
  profileRevision?: number
  walletId?: string
  billingProfileId?: string
  source: {
    kind: 'owner' | 'agent' | 'app'
    agentKey?: string
    agentName?: string
    appName?: string
    label: string
    retired?: boolean
  }
  state: OrderState
  reasonCode?: string
  reasonMessage?: string
  simulationMode?: 'normal' | 'lost_response' | 'price_change' | 'card_only_no_order' | 'declined'
  item: {
    product: string
    variant?: string
    quantity: number
    url?: string
    seller: string
    storefront?: string
    returnTerms?: string
    warrantyTerms?: string
  }
  pricing: {
    currency: string
    itemMinor: number
    discountMinor: number
    shippingMinor: number
    taxMinor: number
    totalMinor: number
    comparableMinor?: number
    comparableSource?: string
    comparableAt?: string
  }
  previousTotalMinor?: number
  delivery: {
    recipientPersonSlug?: string
    recipientLabel?: string
    addressId?: string
    addressRevision?: number
    addressSnapshot?: string
    method?: string
    expectedWindow?: string
    status: 'pending' | 'label_created' | 'in_transit' | 'delivered' | 'issue'
    trackingNumber?: string
    carrier?: string
    deliveredAt?: string
  }
  decision: {
    required: boolean
    kind?: 'approve_order' | 'price_change' | 'uncertain_order' | 'refund_review' | 'missing_info'
    summary?: string
    approvedBy?: 'owner' | 'grant'
    grantRevision?: number
    decidedAt?: string
    expiresAt?: string
    boundRevision?: number
  }
  reservation: {
    active: boolean
    amountMinor: number
    currency: string
    reservedAt?: string
    releasedAt?: string
    convertedToSpendAt?: string
  }
  attempts: OrderAttempt[]
  merchant: {
    orderNumber?: string
    confirmedAt?: string
    receiptRef?: string
    receiptStatus: 'none' | 'pending' | 'verified'
    storeAccountMode?: MerchantAccountMode
    checkoutScreenshotPath?: string
  }
  payments: OrderPaymentEntry[]
  returns: {
    status: 'none' | 'requested' | 'in_transit' | 'received' | 'completed'
    eligibleUntil?: string
    expectedRefundMinor?: number
    excludedShippingMinor?: number
    receivedRefundMinor: number
    trackingNumber?: string
    expectedDate?: string
    notes?: string
  }
  warranty: {
    status: 'unknown' | 'documented' | 'claimed'
    issuer?: string
    coverageUntil?: string
    instructions?: string
  }
  evidence: OrderEvidence[]
  allocations: ProjectAllocation[]
  trackedItemId?: string
  createdAt: string
  updatedAt: string
}

export type PaymentDirection = 'send' | 'receive' | 'request' | 'transfer' | 'repeat'

export interface PaymentRecord {
  id: string
  owner: AccountOwner
  environment: 'live' | 'test'
  direction: PaymentDirection
  status:
    | 'pending_approval'
    | 'processing'
    | 'unconfirmed'
    | 'settled'
    | 'partially_paid'
    | 'expired'
    | 'declined'
    | 'cancelled'
  partyName: string
  partyPersonSlug?: string
  destinationLabel: string
  purpose: string
  role?: 'payment' | 'reimbursement' | 'gift' | 'invoice' | 'transfer'
  amount: MinorAmount
  fee?: MinorAmount
  receivedMinor?: number
  conversion?: {
    from: MinorAmount
    to: MinorAmount
    rate: string
    quotedAt: string
  }
  sourceWalletId?: string
  destinationWalletId?: string
  providerRef?: string
  lastEvent?: string
  expectedArrival?: string
  deadline?: string
  allowPartial?: boolean
  linkedOrderId?: string
  linkedSaleId?: string
  linkedCommitmentId?: string
  agentKey?: string
  repeat?: {
    kind: 'sky_schedule' | 'merchant_subscription'
    cadence: string
    timezone: string
    perPaymentCapMinor: number
    endDate?: string
    totalLimitMinor?: number
    nextRunDate?: string
    cancelByDate?: string
    merchantCancelConfirmed?: boolean
    paused: boolean
  }
  createdAt: string
  updatedAt: string
}

export interface SaleListing {
  id: string
  revision: number
  owner: AccountOwner
  sellerProfileId?: string
  title: string
  description: string
  price: MinorAmount
  shippingMinor: number
  availableQty: number
  reservedQty: number
  status: 'draft' | 'published' | 'paused' | 'sold_out'
  deliveryRegions: string
  dispatchWindow: string
  returnTerms: string
  ownedItemId?: string
  agentKey?: string
  createdAt: string
  updatedAt: string
}

export interface SaleOrder {
  id: string
  listingId: string
  listingRevision: number
  listingTitle: string
  owner: AccountOwner
  environment: 'live' | 'test'
  buyerName: string
  buyerContact?: string
  buyerPersonSlug?: string
  savedToPeople: boolean
  quantity: number
  grossMinor: number
  feeMinor: number
  reserveHeldMinor: number
  refundedMinor: number
  currency: string
  paymentStatus: 'reserved' | 'pending' | 'unconfirmed' | 'paid' | 'refunded' | 'disputed'
  fulfillmentStatus: 'unfulfilled' | 'packed' | 'shipped' | 'delivered'
  trackingNumber?: string
  handoffRef?: string
  promisedDispatchDate?: string
  dispute?: {
    open: boolean
    amountMinor: number
    dueAt?: string
    reason: string
  }
  pendingRefund?: {
    id: string
    amountMinor: number
    reason: string
    destination: string
    returnReceived: boolean
    status: 'needs_approval' | 'processing' | 'completed'
  }
  agentKey?: string
  contributors: Array<{ agentKey?: string; label: string; role: string }>
  createdAt: string
  updatedAt: string
}

export interface SalePayout {
  id: string
  owner: AccountOwner
  walletId?: string
  destinationLabel: string
  status: 'pending' | 'in_transit' | 'deposited'
  grossMinor: number
  feeMinor: number
  reserveMinor: number
  netMinor: number
  currency: string
  expectedDate?: string
  depositedAt?: string
  allocations: Array<{ saleOrderId: string; amountMinor: number }>
  providerRef?: string
  createdAt: string
}

export type CommitmentGroup = 'i_owe' | 'owed_to_me' | 'conditional'

export interface CommitmentRecord {
  id: string
  owner: AccountOwner
  group: CommitmentGroup
  kind:
    | 'subscription'
    | 'supplier_invoice'
    | 'customer_invoice'
    | 'sponsored_gift'
    | 'purchase_hold'
    | 'customer_refund'
    | 'sale_fulfillment'
    | 'agent_service'
  title: string
  counterparty: string
  personSlug?: string
  agentKey?: string
  status: 'open' | 'awaiting_verification' | 'partially_fulfilled' | 'resolved' | 'cancelled' | 'disputed'
  totalMinor?: number
  settledMinor?: number
  remainingMinor?: number
  currency?: string
  estimated?: boolean
  dueDate?: string
  cancelCutoff?: string
  timezone?: string
  evidenceSummary: string
  linkedHref?: string
  linkedRecordId?: string
  derived?: boolean
  createdAt: string
  updatedAt: string
}

export interface OwnedItem {
  id: string
  name: string
  ownerKind: 'personal' | 'business' | 'shared' | 'borrowed'
  holderName?: string
  holderPersonSlug?: string
  location?: string
  loan?: {
    borrowerName: string
    borrowerPersonSlug?: string
    lentAt: string
    expectedReturn?: string
    returnedAt?: string
  }
  purchaseOrderId?: string
  purchaseDate?: string
  purchasePrice?: MinorAmount
  seller?: string
  serialNumber?: string
  condition?: string
  accessories: string[]
  returnWindowEnd?: string
  warrantyUntil?: string
  warrantyIssuer?: string
  lastConfirmedUse?: string
  lastUseSource?: string
  estimatedValueLowMinor?: number
  estimatedValueHighMinor?: number
  estimatedCurrency?: string
  comparableNote?: string
  sellable: boolean
  transferRestriction?: string
  status: 'active' | 'listed' | 'sold' | 'returned' | 'retired'
  listingId?: string
  remindAfter?: string
  createdAt: string
  updatedAt: string
}

export interface RequestKeyEntry {
  scope: string
  bodyHash: string
  result: unknown
  createdAt: string
}

/** A delegated spending authorization is separate from an owner-browser purchase order. */
export interface AgentCard extends CardSummary {
  agentKey: string
  agentName: string
  registration: string
  slug: string
  reference: string
  checkoutOrigin?: string
  grantRevision: number
  profileId?: string
  profileRevision?: number
  walletId: string
  funding: string
  createdAt: string
  updatedAt: string
  attempt?: string
  providerRef?: string
  lastFour?: string
  closeAt?: string
  chargedMinor?: number
  error?: string
}

export interface MoneyState {
  version: 1
  globalPaused: boolean
  globalPausedAt?: string
  wallets: WalletRecord[]
  billingProfiles: BillingProfile[]
  deliveryAddresses: PrivateDeliveryAddress[]
  purchasingProfiles: PurchasingProfile[]
  sellerProfiles: SellerProfile[]
  agentGrants: AgentMoneyGrant[]
  orders: PurchaseOrder[]
  agentCards: AgentCard[]
  payments: PaymentRecord[]
  listings: SaleListing[]
  saleOrders: SaleOrder[]
  payouts: SalePayout[]
  commitments: CommitmentRecord[]
  ownedItems: OwnedItem[]
  requestKeys: Record<string, RequestKeyEntry>
  processedEvents: Record<string, string>
}

export function emptyMoneyState(): MoneyState {
  return {
    version: 1,
    globalPaused: false,
    wallets: [],
    billingProfiles: [],
    deliveryAddresses: [],
    purchasingProfiles: [],
    sellerProfiles: [],
    agentGrants: [],
    orders: [],
    agentCards: [],
    payments: [],
    listings: [],
    saleOrders: [],
    payouts: [],
    commitments: [],
    ownedItems: [],
    requestKeys: {},
    processedEvents: {},
  }
}

export interface EffectiveAuthority {
  agentKey: string
  level: AgentPermissionLevel
  canPropose: boolean
  canExecute: boolean
  canAutoBuy: boolean
  paused: boolean
  pauseReasons: string[]
  profileId?: string
  profileName?: string
  walletId?: string
  walletLabel?: string
  currency: string
  perOrderCapMinor: number | null
  autoApproveUpToMinor: number | null
  profileMonthlyCapMinor: number | null
  profileSpentMinor: number
  profileReservedMinor: number
  profileRemainingMinor: number | null
  agentMonthlyCapMinor: number | null
  agentSpentMinor: number
  agentReservedMinor: number
  agentRemainingMinor: number | null
  effectiveRemainingMinor: number | null
  limitingRule: string
}

export interface ObserveOnlyProposal {
  id: string
  at: string
  product: string
  seller: string
  recipientLabel?: string
  currency: string
  deliveredMinor: number | null
  missingEvidence?: string
}

export interface ObserveOnlyPolicy {
  currency: string
  autoApproveUpToMinor: number | null
  perOrderCapMinor: number | null
  monthlyCapMinor: number | null
  openingCommitmentsMinor: number
  allowedSellers: string[]
  allowedRecipients: string[]
}

export type ObserveOnlyOutcome = 'within_rules' | 'needs_review' | 'blocked' | 'missing_evidence'

export interface ObserveOnlyRow {
  proposal: ObserveOnlyProposal
  outcome: ObserveOnlyOutcome
  rule: string
  explanation: string
  proceedsInApproveNone: boolean
  proceedsInApproveAll: boolean
  remainingAfterApproveNoneMinor: number | null
  remainingAfterApproveAllMinor: number | null
}

export interface ObserveOnlyReport {
  policy: ObserveOnlyPolicy
  source: 'history' | 'sample' | 'custom'
  note?: string
  rows: ObserveOnlyRow[]
  counts: Record<ObserveOnlyOutcome, number>
  totals: {
    withinRulesMinor: number
    needsReviewMinor: number
    blockedMinor: number
    approveNoneMinor: number
    approveAllMinor: number
    remainingApproveNoneMinor: number | null
    remainingApproveAllMinor: number | null
  }
}
