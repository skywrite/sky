import { randomUUID } from 'node:crypto'
import { Hono, type MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { AgentsHost } from '#lib/agents/host.ts'
import { defaultGrant, orderNeedsOwnerDecision, periodUsage, resolveEffectiveAuthority } from '#lib/money/budget.ts'
import { cardDecision, cardId, type PaymentList } from '#lib/money/cardProtocol.ts'
import { periodMonthOf } from '#lib/money/format.ts'
import { MoneyError, type MoneyStore } from '#lib/money/store.ts'
import {
  accountOwnerSchema,
  agentPermissionLevelSchema,
  checkoutEmailSchema,
  itemScopeSchema,
  minorAmountSchema,
  providerKindSchema,
  walletActionSchema,
  walletKindSchema,
} from '#lib/money/types.ts'
import { normalizeAllowedDomain } from '#lib/money/urlGuard.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import { agentApp } from '../agents/bridge.ts'
import type { AppGateway } from '../views/appGateway.ts'

export interface MoneyRoutesOptions {
  store: MoneyStore
  agents?: AgentsHost
  gateway?: AppGateway
}

const line = z.string().trim().min(1).max(240)
const optionalLine = z.string().trim().max(400).optional()
const currencyCode = z.string().trim().min(2).max(12).toUpperCase()

const walletCreateSchema = z.strictObject({
  owner: accountOwnerSchema.default('personal'),
  kind: walletKindSchema,
  provider: providerKindSchema,
  label: line,
  maskedIdentity: z.string().trim().max(80).default('••••'),
  backingAccountId: optionalLine,
  agentKey: optionalLine,
  supportedActions: z.array(walletActionSchema).optional(),
  availableMinor: z.number().int().min(0).optional(),
  currency: currencyCode.optional(),
  network: optionalLine,
  restrictions: optionalLine,
  environment: z.enum(['live', 'test']).optional(),
})

const purchasingProfileSchema = z.strictObject({
  id: optionalLine,
  owner: accountOwnerSchema.default('personal'),
  name: line,
  isDefault: z.boolean().optional(),
  walletId: z.string().trim().max(160).nullable().optional(),
  billingProfileId: z.string().trim().max(160).nullable().optional(),
  defaultAddressId: z.string().trim().max(160).nullable().optional(),
  merchantAccountMode: z.enum(['guest', 'dedicated', 'personal']).default('guest'),
  currency: currencyCode.default('USD'),
  monthlyCapMinor: z.number().int().min(0).nullable(),
  timezone: z.string().trim().min(1).max(80).default('UTC'),
  refundRestoresBudget: z.boolean().default(false),
  allowWholeDollarCeiling: z.boolean().optional(),
  paused: z.boolean().default(false),
  allowedUses: z.array(line).max(20).optional(),
})

const billingProfileSchema = z.strictObject({
  id: optionalLine,
  owner: accountOwnerSchema.default('personal'),
  label: line,
  entityName: line,
  legalName: optionalLine,
  billingEmail: z.string().trim().email().max(200),
  taxIdMasked: optionalLine,
  billingAddress: z.string().trim().max(600).optional(),
  receiptDestination: optionalLine,
})

const addressSchema = z.strictObject({
  id: optionalLine,
  personSlug: line.optional(),
  personName: line,
  label: line,
  recipientLine: line,
  email: checkoutEmailSchema,
  line1: line,
  line2: optionalLine,
  locality: line,
  region: optionalLine,
  postalCode: line,
  country: z.string().trim().min(2).max(80).default('United States'),
  phone: optionalLine,
  deliveryNotes: optionalLine,
  preferred: z.boolean().optional(),
})

const sellerProfileSchema = z.strictObject({
  id: optionalLine,
  owner: accountOwnerSchema.default('business'),
  displayName: line,
  supportContact: line,
  collectionWalletId: z.string().trim().max(160).nullable().optional(),
  payoutWalletId: z.string().trim().max(160).nullable().optional(),
  payoutDestinationLabel: optionalLine,
  currency: currencyCode.default('USD'),
  returnPolicy: z.string().trim().min(1).max(500),
  fulfillmentResponsibility: z.enum(['seller', 'marketplace']).default('seller'),
  approvedChannels: z.array(line).max(20).optional(),
})

const agentGrantSchema = z.strictObject({
  level: agentPermissionLevelSchema,
  paused: z.boolean().default(false),
  profileId: z.string().trim().max(160).nullable().optional(),
  walletId: z.string().trim().max(160).nullable().optional(),
  defaultAddressId: z.string().trim().max(160).nullable().optional(),
  currency: currencyCode.default('USD'),
  perOrderCapMinor: z.number().int().min(0).nullable(),
  monthlyCapMinor: z.number().int().min(0).nullable(),
  autoApproveUpToMinor: z.number().int().min(0).nullable(),
  itemScope: itemScopeSchema.default('exact_items'),
  allowedSellers: z.array(line).max(50).default([]),
  allowedSellerDomains: z.array(line).max(50).default([]),
  allowedRecipients: z.array(line).max(50).default([]),
  assignmentScope: z.string().trim().max(240).nullable().optional(),
  expiresAt: z.string().trim().max(32).nullable().optional(),
  canSell: z.boolean().default(false),
  canCollect: z.boolean().default(false),
  canRefund: z.boolean().default(false),
  canHireService: z.boolean().default(false),
  canTransfer: z.boolean().default(false),
})

const simulateRulesSchema = z.strictObject({
  currency: currencyCode.default('USD'),
  autoApproveUpToMinor: z.number().int().min(0).nullable(),
  perOrderCapMinor: z.number().int().min(0).nullable(),
  monthlyCapMinor: z.number().int().min(0).nullable(),
  openingCommitmentsMinor: z.number().int().min(0).default(0),
  allowedSellers: z.array(line).max(50).default([]),
  allowedRecipients: z.array(line).max(50).default([]),
  useSample: z.boolean().optional(),
})

const proposeOrderSchema = z.strictObject({
  requestId: optionalLine,
  owner: accountOwnerSchema.optional(),
  environment: z.enum(['live', 'test']).optional(),
  agentKey: optionalLine,
  agentName: optionalLine,
  appName: optionalLine,
  product: line,
  variant: optionalLine,
  quantity: z.number().int().min(1).max(50).default(1),
  seller: line,
  storefront: optionalLine,
  url: optionalLine,
  currency: currencyCode.default('USD'),
  itemMinor: z.number().int().min(1),
  shippingMinor: z.number().int().min(0).default(0),
  taxMinor: z.number().int().min(0).default(0),
  comparableMinor: z.number().int().min(0).optional(),
  comparableSource: optionalLine,
  returnTerms: optionalLine,
  warrantyTerms: optionalLine,
  profileId: optionalLine,
  walletId: optionalLine,
  addressId: optionalLine,
  recipientLabel: optionalLine,
  simulationMode: z.enum(['normal', 'lost_response', 'price_change', 'card_only_no_order', 'declined']).optional(),
})

const paymentCreateSchema = z.strictObject({
  owner: accountOwnerSchema.default('personal'),
  direction: z.enum(['send', 'receive', 'request', 'transfer', 'repeat']),
  partyName: line,
  partyPersonSlug: optionalLine,
  destinationLabel: line,
  purpose: line,
  role: z.enum(['payment', 'reimbursement', 'gift', 'invoice', 'transfer']).optional(),
  amount: minorAmountSchema,
  fee: minorAmountSchema.optional(),
  sourceWalletId: optionalLine,
  destinationWalletId: optionalLine,
  deadline: optionalLine,
  allowPartial: z.boolean().optional(),
  expectedArrival: optionalLine,
  environment: z.enum(['live', 'test']).optional(),
  confirmed: z.boolean().optional(),
  repeat: z
    .strictObject({
      kind: z.enum(['sky_schedule', 'merchant_subscription']),
      cadence: line,
      timezone: z.string().trim().min(1).max(80).default('UTC'),
      perPaymentCapMinor: z.number().int().min(1),
      endDate: optionalLine,
      totalLimitMinor: z.number().int().min(1).optional(),
      nextRunDate: optionalLine,
      cancelByDate: optionalLine,
      paused: z.boolean().default(false),
    })
    .optional(),
})

const listingSchema = z.strictObject({
  id: optionalLine,
  owner: accountOwnerSchema.default('business'),
  sellerProfileId: optionalLine,
  title: line,
  description: z.string().trim().max(2000).default(''),
  price: minorAmountSchema,
  shippingMinor: z.number().int().min(0).default(0),
  availableQty: z.number().int().min(0).max(10000),
  status: z.enum(['draft', 'published', 'paused', 'sold_out']).optional(),
  deliveryRegions: optionalLine,
  dispatchWindow: optionalLine,
  returnTerms: optionalLine,
  ownedItemId: optionalLine,
  agentKey: optionalLine,
})

const commitmentSchema = z.strictObject({
  id: optionalLine,
  owner: accountOwnerSchema.default('personal'),
  group: z.enum(['i_owe', 'owed_to_me', 'conditional']),
  kind: z.enum([
    'subscription',
    'supplier_invoice',
    'customer_invoice',
    'sponsored_gift',
    'purchase_hold',
    'customer_refund',
    'sale_fulfillment',
    'agent_service',
  ]),
  title: line,
  counterparty: line,
  personSlug: optionalLine,
  agentKey: optionalLine,
  status: z
    .enum(['open', 'awaiting_verification', 'partially_fulfilled', 'resolved', 'cancelled', 'disputed'])
    .optional(),
  totalMinor: z.number().int().min(0).optional(),
  settledMinor: z.number().int().min(0).optional(),
  currency: currencyCode.optional(),
  estimated: z.boolean().optional(),
  dueDate: optionalLine,
  cancelCutoff: optionalLine,
  timezone: optionalLine,
  evidenceSummary: z.string().trim().min(1).max(600),
})

const ownedItemSchema = z.strictObject({
  id: optionalLine,
  name: line,
  ownerKind: z.enum(['personal', 'business', 'shared', 'borrowed']).default('personal'),
  holderName: optionalLine,
  holderPersonSlug: optionalLine,
  location: optionalLine,
  serialNumber: optionalLine,
  condition: optionalLine,
  accessories: z.array(line).max(30).optional(),
  purchaseDate: optionalLine,
  purchasePrice: minorAmountSchema.optional(),
  seller: optionalLine,
  warrantyUntil: optionalLine,
  warrantyIssuer: optionalLine,
  lastConfirmedUse: optionalLine,
  lastUseSource: optionalLine,
  estimatedValueLowMinor: z.number().int().min(0).optional(),
  estimatedValueHighMinor: z.number().int().min(0).optional(),
  estimatedCurrency: currencyCode.optional(),
  comparableNote: optionalLine,
  sellable: z.boolean().optional(),
  transferRestriction: optionalLine,
  status: z.enum(['active', 'listed', 'sold', 'returned', 'retired']).optional(),
  remindAfter: optionalLine,
})

export function createMoneyRoutes({ store, agents, gateway }: MoneyRoutesOptions): Hono {
  const app = new Hono()

  const privateHeaders: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    if (agents?.identity()) {
      return c.json({ message: 'Money belongs to the owner’s Sky.' }, 403)
    }
    await next()
  }

  app.use('*', privateHeaders)

  app.onError((error, c) => {
    if (error instanceof MoneyError) return c.json({ message: error.message, code: error.code }, error.status)
    const msg = error instanceof Error ? error.message : 'Unexpected Money service error.'
    return c.json({ message: msg }, 500)
  })

  // The owner page supplies its current frame capability. The opaque app origin cannot read or decide here.
  app.on(['GET', 'POST'], '/app-cards', async (c) => {
    const origin = new URL(c.req.url).origin
    const session = gateway?.paymentSession(c.req.header('x-sky-app-frame') ?? '', origin)
    const post = c.req.method === 'POST'
    if (
      !agents ||
      !session ||
      c.req.header('sec-fetch-site') !== 'same-origin' ||
      (post && (c.req.header('origin') !== origin || c.req.header('content-type') !== 'application/json'))
    )
      return c.json({ message: 'Open this payment in the active Sky app.' }, 403)
    const { key, registration, slug, port, revision } = session
    const verify = () =>
      agents.withAgent(key, async (current) => {
        if (current.registration !== registration || current.port !== port)
          throw new MoneyError('This agent changed. Reopen the app.', 409)
        return current.name
      })
    if (post) {
      const parsed = cardDecision.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success || parsed.data.slug !== slug)
        return c.json({ message: 'Review the payment in the requesting app.' }, 400)
      if (parsed.data.action === 'authorize') {
        const live = await agentApp(agents, key, slug, registration).catch(() => null)
        if (!live || live.port !== port || live.app.revision !== revision || live.app.server !== 'running')
          return c.json({ message: 'The app changed or disconnected. Reopen it before authorizing.' }, 409)
      }
      await verify()
      // The card belongs to this registration even if the agent is replaced during issuance.
      return c.json(await store.cards.decide(session, parsed.data))
    }
    const id = cardId.safeParse(c.req.query('id'))
    if (!id.success) return c.json({ message: 'Choose a payment request.' }, 400)
    const agent = await verify()
    return c.json({
      agent,
      registration,
      slug,
      cards: await store.cards.list(session, slug, id.data),
    } satisfies PaymentList)
  })

  // ── Overview, Unified Workspace & Privacy Connection ──────────────────

  app.get('/workspace', async (c) => {
    const now = instantNow()
    const state = await store.read((s) => s)
    const listedAgents = await agents?.list().catch(() => ({ agents: [] }))
    const registered = listedAgents?.agents ?? []

    const profiles = state.purchasingProfiles.map((p) => {
      const month = periodMonthOf(now, p.timezone)
      const usage = periodUsage(state.orders, {
        cards: state.agentCards,
        profileId: p.id,
        currency: p.currency,
        timezone: p.timezone,
        month,
        refundRestoresBudget: p.refundRestoresBudget,
      })
      const remainingMinor =
        p.monthlyCapMinor === null ? null : Math.max(0, p.monthlyCapMinor - usage.spentMinor - usage.reservedMinor)
      const agentCount = state.agentGrants.filter((g) => g.profileId === p.id && g.level !== 'off').length
      return {
        ...p,
        spentMinor: usage.spentMinor,
        heldMinor: usage.reservedMinor,
        remainingMinor,
        agentCount,
      }
    })

    const agentKeys = new Set<string>([
      ...registered.map((a) => a.key),
      ...state.agentGrants.map((g) => g.agentKey),
      ...state.orders.map((o) => o.source.agentKey).filter((k): k is string => Boolean(k)),
    ])
    const agentRows = [...agentKeys].map((key) => {
      const meta = registered.find((a) => a.key === key)
      const grant = state.agentGrants.find((g) => g.agentKey === key) ?? defaultGrant(key, now)
      const authority = resolveEffectiveAuthority(state, key, now)
      const prof = grant.profileId ? state.purchasingProfiles.find((p) => p.id === grant.profileId) : undefined
      const usage = periodUsage(state.orders, {
        cards: state.agentCards,
        agentKey: key,
        currency: authority.currency,
        timezone: prof?.timezone ?? 'UTC',
        month: periodMonthOf(now, prof?.timezone ?? 'UTC'),
        refundRestoresBudget: prof?.refundRestoresBudget ?? false,
      })
      return {
        key,
        name: meta?.name ?? key,
        role: meta?.role ?? 'Agent',
        agentStatus: meta?.status ?? 'retired',
        grant,
        authority,
        spentMinor: usage.spentMinor,
        heldMinor: usage.reservedMinor,
      }
    })

    const orders = [...state.orders].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const needsCount = orders.filter(orderNeedsOwnerDecision).length
    const hasPrivacyKey = store.privacy ? await store.privacy.hasKey().catch(() => false) : false
    let wallets = state.wallets
    if (hasPrivacyKey && !wallets.some((w) => w.provider === 'privacy' && w.connectionStatus === 'connected')) {
      const status = await store.privacy?.status().catch(() => null)
      if (status?.connected) {
        await store.syncPrivacySources(status.fundingSources)
        wallets = await store.read((s) => s.wallets)
      }
    }
    const hasPrivacyWallet = wallets.some((w) => w.provider === 'privacy' && w.connectionStatus === 'connected')
    const privacyConnected = hasPrivacyKey || hasPrivacyWallet

    return c.json({
      asOf: now,
      globalPaused: state.globalPaused,
      globalPausedAt: state.globalPausedAt,
      needsCount,
      hasPrivacyWallet,
      privacyConnected,
      orders,
      profiles,
      wallets,
      billingProfiles: state.billingProfiles,
      deliveryAddresses: state.deliveryAddresses,
      agents: agentRows,
    })
  })

  app.get('/privacy', async (c) => {
    if (!store.privacy) return c.json({ connected: false, fundingSources: [] })
    return c.json(await store.privacy.status())
  })

  app.post('/privacy/key', async (c) => {
    if (!store.privacy) return c.json({ message: 'Privacy integration is unavailable on this host.' }, 503)
    const body = z
      .strictObject({ apiKey: z.string().trim().min(1).max(400) })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Paste your Privacy.com API key.' }, 400)
    const saved = await store.privacy.saveKey(body.data.apiKey)
    if (!saved.ok) return c.json({ message: saved.message }, 400)
    const wallets = await store.syncPrivacySources(saved.sources)
    return c.json({ ok: true, fundingSources: saved.sources, wallets })
  })

  app.delete('/privacy', async (c) => {
    if (!store.privacy) return c.json({ ok: true })
    await store.privacy.removeKey()
    const affected = await store.disconnectPrivacyWallets()
    return c.json({ ok: true, ...affected })
  })

  app.get('/overview', async (c) => {
    const ownerParam = c.req.query('owner')
    const owner = ownerParam === 'personal' || ownerParam === 'business' ? ownerParam : 'all'
    return c.json(await store.overview({ owner }))
  })

  app.get('/summary', async (c) => {
    return c.json(await store.settingsSummary())
  })

  app.get('/settings', async (c) => {
    const data = await store.read((s) => ({
      globalPaused: s.globalPaused,
      globalPausedAt: s.globalPausedAt,
      purchasingProfiles: s.purchasingProfiles,
      wallets: s.wallets,
      billingProfiles: s.billingProfiles,
      deliveryAddresses: s.deliveryAddresses,
      sellerProfiles: s.sellerProfiles,
      agentGrants: s.agentGrants,
    }))
    const listedAgents = await agents?.list().catch(() => ({ agents: [] }))
    const registered = listedAgents?.agents ?? []
    const keys = new Set<string>([...registered.map((a) => a.key), ...data.agentGrants.map((g) => g.agentKey)])
    const now = instantNow()
    const state = await store.read((s) => s)
    const agentAuthorities = [...keys].map((key) => {
      const meta = registered.find((a) => a.key === key)
      const grant = data.agentGrants.find((g) => g.agentKey === key) ?? defaultGrant(key, now)
      return {
        key,
        name: meta?.name ?? key,
        role: meta?.role ?? 'Agent',
        status: meta?.status ?? 'retired',
        grant,
        authority: resolveEffectiveAuthority(state, key, now),
      }
    })
    return c.json({ ...data, agentAuthorities })
  })

  app.post('/settings/pause-all', async (c) => {
    const body = z.strictObject({ paused: z.boolean() }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Specify paused: true or false.' }, 400)
    return c.json(await store.setGlobalPause(body.data.paused))
  })

  // ── Profiles, Billing & Private Delivery Addresses ────────────────────

  app.post('/profiles', async (c) => {
    const parsed = purchasingProfileSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Check the purchasing profile fields and try again.' }, 400)
    const d = parsed.data
    return c.json(
      await store.savePurchasingProfile({
        ...d,
        walletId: d.walletId ?? undefined,
        billingProfileId: d.billingProfileId ?? undefined,
        defaultAddressId: d.defaultAddressId ?? undefined,
      }),
    )
  })

  app.delete('/profiles/:id', async (c) => {
    await store.deletePurchasingProfile(c.req.param('id'))
    return c.json({ ok: true })
  })

  app.post('/billing-profiles', async (c) => {
    const parsed = billingProfileSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Enter a valid billing profile name, entity, and email.' }, 400)
    return c.json(await store.saveBillingProfile(parsed.data))
  })

  app.delete('/billing-profiles/:id', async (c) => {
    await store.deleteBillingProfile(c.req.param('id'))
    return c.json({ ok: true })
  })

  app.get('/addresses', async (c) => {
    const slug = c.req.query('person')
    const addresses = await store.read((s) =>
      slug
        ? s.deliveryAddresses.filter((a) => a.personSlug?.toLowerCase() === slug.toLowerCase())
        : s.deliveryAddresses,
    )
    return c.json({ addresses })
  })

  app.post('/addresses', async (c) => {
    const parsed = addressSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success && parsed.error.issues.some((issue) => issue.path[0] === 'email'))
      return c.json({ message: 'Enter a valid checkout email or leave it blank.' }, 400)
    if (!parsed.success)
      return c.json({ message: 'Fill in the recipient, label, street address, city, and postal code.' }, 400)
    return c.json(await store.saveDeliveryAddress(parsed.data))
  })

  app.delete('/addresses/:id', async (c) => {
    await store.deleteDeliveryAddress(c.req.param('id'))
    return c.json({ ok: true })
  })

  // ── Wallets ───────────────────────────────────────────────────────────

  app.get('/wallets', async (c) => {
    const data = await store.read((s) => ({
      wallets: s.wallets,
      purchasingProfiles: s.purchasingProfiles,
      agentGrants: s.agentGrants,
      orders: s.orders.map((o) => ({
        id: o.id,
        walletId: o.walletId,
        state: o.state,
        product: o.item.product,
        totalMinor: o.pricing.totalMinor,
        currency: o.pricing.currency,
      })),
    }))
    return c.json(data)
  })

  app.post('/wallets', async (c) => {
    const parsed = walletCreateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Check the wallet name, kind, and provider.' }, 400)
    const d = parsed.data
    const now = instantNow()
    const balances =
      d.availableMinor !== undefined
        ? [
            {
              label: d.kind === 'card_issuer' ? 'Account limit' : 'Available',
              kind: (d.kind === 'card_issuer' ? 'card_limit' : 'available') as 'available' | 'card_limit',
              amount: {
                currency: d.currency ?? 'USD',
                minor: d.availableMinor,
                ...(d.network ? { network: d.network } : {}),
              },
              observedAt: now,
              includesHolds: true,
            },
          ]
        : []
    const wallet = await store.createWallet({
      owner: d.owner,
      kind: d.kind,
      provider: d.provider,
      label: d.label,
      maskedIdentity: d.maskedIdentity,
      backingAccountId: d.backingAccountId,
      agentKey: d.agentKey,
      supportedActions: d.supportedActions,
      balances,
      restrictions: d.restrictions,
      environment: d.environment,
    })
    return c.json(wallet, 201)
  })

  app.post('/wallets/:id/pause', async (c) => {
    const body = z.strictObject({ paused: z.boolean() }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Specify paused: true or false.' }, 400)
    return c.json(await store.toggleWalletPause(c.req.param('id'), body.data.paused))
  })

  app.post('/wallets/sync-privacy', async (c) => {
    if (!store.privacy) return c.json({ message: 'Privacy integration is unavailable on this host.' }, 503)
    const status = await store.privacy.status()
    if (!status.connected) {
      return c.json({ message: status.error ?? 'Connect Privacy in Settings → Connections first.' }, 409)
    }
    const wallets = await store.syncPrivacySources(status.fundingSources)
    return c.json({ ok: true, wallets })
  })

  app.post('/wallets/switch-profile', async (c) => {
    const body = z.strictObject({ profileId: line, walletId: line }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Choose a profile and payment method.' }, 400)
    return c.json(await store.switchProfileMethod(body.data.profileId, body.data.walletId))
  })

  // ── Purchases ─────────────────────────────────────────────────────────

  app.get('/purchases', async (c) => {
    const q = (c.req.query('q') ?? '').trim().toLowerCase()
    const ownerParam = c.req.query('owner')
    const stateParam = c.req.query('state')
    const agentParam = c.req.query('agent')
    const result = await store.read((s) => {
      let orders = [...s.orders]
      if (ownerParam === 'personal' || ownerParam === 'business') orders = orders.filter((o) => o.owner === ownerParam)
      if (stateParam && stateParam !== 'all') orders = orders.filter((o) => o.state === stateParam)
      if (agentParam) orders = orders.filter((o) => o.source.agentKey === agentParam)
      if (q) {
        orders = orders.filter((o) =>
          [
            o.item.product,
            o.item.variant,
            o.item.seller,
            o.delivery.recipientLabel,
            o.source.label,
            o.source.agentName,
            o.merchant.orderNumber,
            o.id,
            String(o.pricing.totalMinor / 100),
          ]
            .filter(Boolean)
            .some((field) => String(field).toLowerCase().includes(q)),
        )
      }
      orders.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      return {
        orders,
        purchasingProfiles: s.purchasingProfiles,
        deliveryAddresses: s.deliveryAddresses,
        wallets: s.wallets,
      }
    })
    return c.json(result)
  })

  app.get('/purchases/:id', async (c) => {
    const id = c.req.param('id')
    const data = await store.read((s) => {
      const order = s.orders.find((o) => o.id === id)
      if (!order) return null
      return {
        order,
        purchasingProfiles: s.purchasingProfiles,
        deliveryAddresses: s.deliveryAddresses,
        wallets: s.wallets,
      }
    })
    if (!data) return c.json({ message: 'Purchase not found.' }, 404)
    return c.json(data)
  })

  app.post('/purchases/propose', async (c) => {
    const parsed = proposeOrderSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Check the item, seller, and price fields.' }, 400)
    const d = parsed.data
    const order = await store.proposePurchase({
      requestId: d.requestId,
      owner: d.owner,
      environment: d.environment ?? (d.simulationMode ? 'test' : 'live'),
      source: d.agentKey
        ? {
            kind: 'agent',
            agentKey: d.agentKey,
            agentName: d.agentName ?? d.agentKey,
            appName: d.appName,
            label: d.agentName ?? d.agentKey,
          }
        : d.appName
          ? { kind: 'app', appName: d.appName, label: d.appName }
          : { kind: 'owner', label: 'You' },
      listing: {
        url: d.url,
        seller: d.seller,
        storefront: d.storefront,
        product: d.product,
        variant: d.variant,
        quantity: d.quantity,
        observedPrice: { currency: d.currency, minor: d.itemMinor },
        comparablePrice:
          d.comparableMinor !== undefined ? { currency: d.currency, minor: d.comparableMinor } : undefined,
        comparableSource: d.comparableSource,
        returnTerms: d.returnTerms,
        warrantyTerms: d.warrantyTerms,
      },
      shippingMinor: d.shippingMinor,
      taxMinor: d.taxMinor,
      profileId: d.profileId,
      walletId: d.walletId,
      addressId: d.addressId,
      recipientLabel: d.recipientLabel,
      simulationMode: d.simulationMode,
      enforceAgentGrant: false,
    })
    return c.json(order, 201)
  })

  app.post('/purchases/:id/quote', async (c) => {
    const body = z
      .strictObject({
        profileId: optionalLine,
        walletId: optionalLine,
        addressId: optionalLine,
        recipientLabel: optionalLine,
        itemMinor: z.number().int().min(1).optional(),
        shippingMinor: z.number().int().min(0).optional(),
        taxMinor: z.number().int().min(0).optional(),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Invalid quote details.' }, 400)
    return c.json(await store.quoteOrder(c.req.param('id'), body.data))
  })

  app.post('/purchases/:id/approve', async (c) => {
    const body = z
      .strictObject({
        requestId: optionalLine,
        quoteRevision: z.number().int().min(1).optional(),
        profileId: optionalLine,
        walletId: optionalLine,
        addressId: optionalLine,
      })
      .safeParse(await c.req.json().catch(() => ({})))
    if (!body.success) return c.json({ message: 'Invalid approval request.' }, 400)
    return c.json(
      await store.submitPurchase({
        orderId: c.req.param('id'),
        requestId: body.data.requestId ?? `owner-${randomUUID()}`,
        quoteRevision: body.data.quoteRevision,
        actor: { kind: 'owner' },
        profileId: body.data.profileId,
        walletId: body.data.walletId,
        addressId: body.data.addressId,
      }),
    )
  })

  app.post('/purchases/:id/decline', async (c) => {
    const body = z.strictObject({ reason: optionalLine }).safeParse(await c.req.json().catch(() => ({})))
    return c.json(await store.declineOrder(c.req.param('id'), body.success ? body.data.reason : undefined))
  })

  app.post('/purchases/:id/check', async (c) => {
    return c.json(await store.checkOrderStatus(c.req.param('id')))
  })

  app.post('/purchases/:id/delivery', async (c) => {
    const body = z
      .strictObject({
        status: z.enum(['pending', 'label_created', 'in_transit', 'delivered', 'issue']),
        carrier: optionalLine,
        trackingNumber: optionalLine,
        expectedWindow: optionalLine,
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Invalid delivery update.' }, 400)
    return c.json(await store.updateOrderDelivery(c.req.param('id'), body.data))
  })

  app.post('/purchases/:id/refund', async (c) => {
    const body = z
      .strictObject({
        action: z.enum(['start_return', 'post_credit']),
        expectedRefundMinor: z.number().int().min(0).optional(),
        excludedShippingMinor: z.number().int().min(0).optional(),
        expectedDate: optionalLine,
        trackingNumber: optionalLine,
        creditMinor: z.number().int().min(1).optional(),
        providerEventId: optionalLine,
        notes: optionalLine,
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Invalid refund update.' }, 400)
    return c.json(await store.recordOrderRefund(c.req.param('id'), body.data))
  })

  app.post('/purchases/:id/allocations', async (c) => {
    const body = z
      .strictObject({
        allocations: z.array(
          z.strictObject({ projectName: line, amountMinor: z.number().int().min(1), note: optionalLine }),
        ),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Enter valid project names and positive amounts.' }, 400)
    return c.json(await store.saveOrderAllocations(c.req.param('id'), body.data.allocations))
  })

  app.post('/purchases/:id/track', async (c) => {
    const body = z
      .strictObject({ ownerKind: z.enum(['personal', 'business', 'shared', 'borrowed']).optional() })
      .safeParse(await c.req.json().catch(() => ({})))
    const item = await store.trackOwnedItemFromOrder(c.req.param('id'), body.success ? body.data.ownerKind : 'personal')
    return c.json(item, 201)
  })

  // ── Sales ─────────────────────────────────────────────────────────────

  app.get('/sales', async (c) => {
    const ownerParam = c.req.query('owner')
    const data = await store.read((s) => {
      const match = (owner: 'personal' | 'business') =>
        ownerParam === 'personal' || ownerParam === 'business' ? owner === ownerParam : true
      return {
        sellerProfiles: s.sellerProfiles.filter((p) => match(p.owner)),
        listings: [...s.listings].filter((l) => match(l.owner)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        orders: [...s.saleOrders].filter((o) => match(o.owner)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        payouts: [...s.payouts].filter((p) => match(p.owner)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        wallets: s.wallets,
      }
    })
    return c.json(data)
  })

  app.post('/sales/seller-profile', async (c) => {
    const parsed = sellerProfileSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Check seller identity, support contact, and return policy.' }, 400)
    const d = parsed.data
    return c.json(
      await store.saveSellerProfile({
        ...d,
        collectionWalletId: d.collectionWalletId ?? undefined,
        payoutWalletId: d.payoutWalletId ?? undefined,
      }),
    )
  })

  app.post('/sales/listings', async (c) => {
    const parsed = listingSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Check the listing title, price, and quantity.' }, 400)
    return c.json(await store.saveListing(parsed.data), 201)
  })

  app.post('/sales/orders', async (c) => {
    const body = z
      .strictObject({
        listingId: line,
        buyerName: line,
        buyerContact: optionalLine,
        quantity: z.number().int().min(1).default(1),
        feeMinor: z.number().int().min(0).optional(),
        reserveHeldMinor: z.number().int().min(0).optional(),
        promisedDispatchDate: optionalLine,
        eventId: optionalLine,
        environment: z.enum(['live', 'test']).optional(),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Enter a listing and buyer name.' }, 400)
    return c.json(await store.createSaleOrder(body.data), 201)
  })

  app.post('/sales/orders/:id/fulfill', async (c) => {
    const body = z
      .strictObject({
        status: z.enum(['unfulfilled', 'packed', 'shipped', 'delivered']),
        trackingNumber: optionalLine,
        handoffRef: optionalLine,
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Choose a valid fulfillment status.' }, 400)
    return c.json(await store.fulfillSaleOrder(c.req.param('id'), body.data))
  })

  app.post('/sales/orders/:id/refund', async (c) => {
    const body = z
      .strictObject({
        amountMinor: z.number().int().min(1),
        reason: line,
        destination: optionalLine,
        returnReceived: z.boolean().optional(),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Enter a positive refund amount and reason.' }, 400)
    return c.json(await store.proposeSaleRefund(c.req.param('id'), body.data))
  })

  app.post('/sales/orders/:id/refund/approve', async (c) => {
    const body = z.strictObject({ approve: z.boolean() }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Specify approve: true or false.' }, 400)
    return c.json(await store.approveSaleRefund(c.req.param('id'), body.data.approve))
  })

  app.post('/sales/payouts', async (c) => {
    const body = z
      .strictObject({
        owner: accountOwnerSchema.default('business'),
        walletId: optionalLine,
        destinationLabel: line,
        saleOrderIds: z.array(line).min(1),
        reserveMinor: z.number().int().min(0).optional(),
        expectedDate: optionalLine,
        deposited: z.boolean().optional(),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Choose a payout destination and at least one sale.' }, 400)
    return c.json(await store.recordSalePayout(body.data), 201)
  })

  app.post('/sales/payouts/:id/deposit', async (c) => {
    return c.json(await store.markPayoutDeposited(c.req.param('id')))
  })

  // ── Payments ──────────────────────────────────────────────────────────

  app.get('/payments', async (c) => {
    const ownerParam = c.req.query('owner')
    const direction = c.req.query('direction')
    const data = await store.read((s) => {
      let payments = [...s.payments]
      if (ownerParam === 'personal' || ownerParam === 'business')
        payments = payments.filter((p) => p.owner === ownerParam)
      if (direction && direction !== 'all') payments = payments.filter((p) => p.direction === direction)
      payments.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      return { payments, wallets: s.wallets }
    })
    return c.json(data)
  })

  app.post('/payments', async (c) => {
    const parsed = paymentCreateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Check the party, destination, purpose, and amount.' }, 400)
    return c.json(await store.createPayment(parsed.data), 201)
  })

  app.post('/payments/:id/confirm', async (c) => {
    const body = z.strictObject({ approve: z.boolean() }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Specify approve: true or false.' }, 400)
    return c.json(await store.confirmPayment(c.req.param('id'), body.data.approve))
  })

  app.post('/payments/:id/receive', async (c) => {
    const body = z
      .strictObject({ amountMinor: z.number().int().min(1), eventId: optionalLine })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Enter a positive received amount.' }, 400)
    return c.json(await store.recordPaymentReceipt(c.req.param('id'), body.data.amountMinor, body.data.eventId))
  })

  app.post('/payments/:id/pause', async (c) => {
    const body = z.strictObject({ paused: z.boolean() }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Specify paused: true or false.' }, 400)
    return c.json(await store.toggleRepeatPaymentPause(c.req.param('id'), body.data.paused))
  })

  // ── Commitments ───────────────────────────────────────────────────────

  app.get('/commitments', async (c) => {
    const ownerParam = c.req.query('owner')
    const list = await store.listCommitments()
    const filtered =
      ownerParam === 'personal' || ownerParam === 'business' ? list.filter((item) => item.owner === ownerParam) : list
    return c.json({ commitments: filtered })
  })

  app.post('/commitments', async (c) => {
    const parsed = commitmentSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Check the commitment title, party, and evidence.' }, 400)
    return c.json(await store.saveCommitment(parsed.data), 201)
  })

  app.post('/commitments/:id/pay', async (c) => {
    const body = z
      .strictObject({ amountMinor: z.number().int().min(1), eventId: optionalLine })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Enter a positive payment amount.' }, 400)
    return c.json(await store.applyCommitmentPayment(c.req.param('id'), body.data.amountMinor, body.data.eventId))
  })

  // ── Things You Own ────────────────────────────────────────────────────

  app.get('/things', async (c) => {
    const items = await store.read((s) => [...s.ownedItems].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    return c.json({ items })
  })

  app.post('/things', async (c) => {
    const parsed = ownedItemSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Enter at least the item name and owner.' }, 400)
    return c.json(await store.saveOwnedItem(parsed.data), 201)
  })

  app.post('/things/:id/loan', async (c) => {
    const body = z
      .strictObject({ borrowerName: line, borrowerPersonSlug: optionalLine, expectedReturn: optionalLine })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Enter who borrowed the item.' }, 400)
    return c.json(await store.lendOwnedItem(c.req.param('id'), body.data))
  })

  app.post('/things/:id/return', async (c) => {
    return c.json(await store.returnOwnedItemLoan(c.req.param('id')))
  })

  app.post('/things/:id/draft-listing', async (c) => {
    const body = z
      .strictObject({ priceMinor: z.number().int().min(0).optional() })
      .safeParse(await c.req.json().catch(() => ({})))
    return c.json(
      await store.draftListingFromOwnedItem(c.req.param('id'), body.success ? body.data.priceMinor : undefined),
      201,
    )
  })

  // ── Agent Activity, Grants & Observe Only ─────────────────────────────

  app.get('/agents', async (c) => {
    const listedAgents = await agents?.list().catch(() => ({ agents: [] }))
    const registered = listedAgents?.agents ?? []
    const state = await store.read((s) => s)
    const keys = new Set<string>([
      ...registered.map((a) => a.key),
      ...state.agentGrants.map((g) => g.agentKey),
      ...state.orders.map((o) => o.source.agentKey).filter((k): k is string => Boolean(k)),
      ...state.saleOrders.map((s) => s.agentKey).filter((k): k is string => Boolean(k)),
    ])
    const rows = await Promise.all(
      [...keys].map(async (key) => {
        const meta = registered.find((a) => a.key === key)
        const metrics = await store.agentMetrics(key)
        return {
          ...metrics,
          name: meta?.name ?? key,
          role: meta?.role ?? 'Retired or external agent',
          agentStatus: meta?.status ?? 'retired',
        }
      }),
    )
    return c.json({
      globalPaused: state.globalPaused,
      agents: rows,
      purchasingProfiles: state.purchasingProfiles,
      deliveryAddresses: state.deliveryAddresses,
    })
  })

  app.get('/agents/:key', async (c) => {
    const key = c.req.param('key')
    const listedAgents = await agents?.list().catch(() => ({ agents: [] }))
    const meta = listedAgents?.agents.find((a) => a.key === key)
    const metrics = await store.agentMetrics(key)
    const state = await store.read((s) => s)
    return c.json({
      ...metrics,
      name: meta?.name ?? key,
      role: meta?.role ?? 'Agent',
      agentStatus: meta?.status ?? 'retired',
      globalPaused: state.globalPaused,
      purchasingProfiles: state.purchasingProfiles,
      deliveryAddresses: state.deliveryAddresses,
    })
  })

  app.put('/agents/:key/grant', async (c) => {
    const parsed = agentGrantSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json({ message: 'Check the agent permission level, limits, and payment method.' }, 400)
    const d = parsed.data
    const invalidDomains: string[] = []
    const normalizedDomains: string[] = []
    for (const rawDomain of d.allowedSellerDomains) {
      const normalized = normalizeAllowedDomain(rawDomain)
      if (!normalized) {
        invalidDomains.push(rawDomain)
      } else if (!normalizedDomains.includes(normalized)) {
        normalizedDomains.push(normalized)
      }
    }
    if (invalidDomains.length > 0) {
      return c.json(
        {
          message: `Invalid store domain${invalidDomains.length === 1 ? '' : 's'}: ${invalidDomains.join(', ')}. Use public HTTPS domains like store.example.com (no IP addresses, local hosts, or shared hosting suffixes).`,
        },
        400,
      )
    }
    return c.json(
      await store.saveAgentGrant(c.req.param('key'), {
        ...d,
        allowedSellerDomains: normalizedDomains,
        profileId: d.profileId ?? undefined,
        walletId: d.walletId ?? undefined,
        defaultAddressId: d.defaultAddressId ?? undefined,
        assignmentScope: d.assignmentScope ?? undefined,
        expiresAt: d.expiresAt ?? undefined,
      }),
    )
  })

  app.get('/agents/:key/pause-preview', async (c) => {
    return c.json(await store.previewAgentPause(c.req.param('key')))
  })

  app.post('/agents/:key/pause', async (c) => {
    const body = z.strictObject({ paused: z.boolean() }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ message: 'Specify paused: true or false.' }, 400)
    return c.json(await store.saveAgentGrant(c.req.param('key'), { paused: body.data.paused }))
  })

  app.post('/agents/:key/simulate', async (c) => {
    const parsed = simulateRulesSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Check the simulation limits and sellers.' }, 400)
    const { useSample, ...policy } = parsed.data
    return c.json(await store.simulateAgentRules(c.req.param('key'), policy, { useSample }))
  })

  // ── Cross-Sky Read Summaries ──────────────────────────────────────────

  app.get('/person/:slug', async (c) => {
    return c.json(await store.summaryForPerson(c.req.param('slug')))
  })

  app.get('/project/:name', async (c) => {
    return c.json(await store.summaryForProject(c.req.param('name')))
  })

  return app
}
