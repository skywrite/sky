import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { broker } from '#lib/agents/broker/dispatch.ts'
import { createAgentsHost } from '#lib/agents/host.ts'
import type { Binding } from '#lib/agents/software/connection.ts'
import { runObserveOnlySimulation, sampleObserveOnlyProposals } from '#lib/money/budget.ts'
import { redactCardSecrets } from '#lib/money/checkoutBrowser.ts'
import { formatMinor, parseMajorToMinor } from '#lib/money/format.ts'
import { createPrivacyApiClient, createPrivacyConnectionHost } from '#lib/money/providers.ts'
import { createMoneyStore } from '#lib/money/store.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { moneyRows } from '#service/handler/needsYou/money.ts'
import { assert, test } from '#test'

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix))
}

test('formatMinor and parseMajorToMinor handle exact integer minor units and Hide amounts', () => {
  assert({
    given: 'fiat and stablecoin exact minor units and Hide amounts flag',
    should: 'format and parse without floating-point drift',
    actual: [
      formatMinor({ currency: 'USD', minor: 9900 }),
      formatMinor({ currency: 'USD', minor: 9720 }),
      formatMinor({ currency: 'USD', minor: 9900 }, { hide: true }),
      formatMinor({ currency: 'USDC', minor: 80_000_000, network: 'Base' }),
      parseMajorToMinor('97.20', 'USD'),
      parseMajorToMinor('$1,240.50', 'USD'),
      parseMajorToMinor('97.205', 'USD'),
    ],
    expected: ['$99.00', '$97.20', '••••', '80 USDC (Base)', 9720, 124050, null],
  })
})

test('Privacy API client refuses fractional-cent card limits without silently rounding', async () => {
  let fetched = false
  const client = createPrivacyApiClient(async () => {
    fetched = true
    return new Response(JSON.stringify({ token: 't1', last_four: '1234', state: 'OPEN' }), { status: 200 })
  })
  const fractional = await client.createSingleUseCard('test-key', {
    amountMinor: 9720,
    currency: 'USD',
    memo: 'Desk Lamp',
  })
  const whole = await client.createSingleUseCard('test-key', {
    amountMinor: 9900,
    currency: 'USD',
    memo: 'Desk Lamp',
  })
  assert({
    given: 'a $97.20 fractional total vs a $99.00 whole-dollar total on Privacy',
    should: 'reject fractional cents before calling Privacy and allow whole dollars',
    actual: [fractional.ok, fractional.unsupported, fetched, whole.ok, whole.cardLast4],
    expected: [false, true, true, true, '1234'],
  })
})

test('Purchase recovery across restart and duplicate refund event deduplication', async () => {
  const dir = await tempDir('sky-money-recovery-')
  try {
    const store1 = createMoneyStore({ dataDir: dir, now: () => '2026-12-24T12:00:00.000Z' })
    await store1.saveAgentGrant('shopper', { level: 'propose' })
    const proposed = await store1.proposePurchase({
      environment: 'test',
      source: {
        kind: 'agent',
        agentKey: 'shopper',
        agentName: 'Shopper',
        appName: 'Screenshot Finds',
        label: 'Shopper',
      },
      listing: {
        seller: 'Atlas Lighting',
        product: 'Desk Lamp',
        variant: 'Matte Blue',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 9000 },
      },
      shippingMinor: 900,
      recipientLabel: 'Jane Doe → Home',
      simulationMode: 'lost_response',
    })

    const submitted = await store1.submitPurchase({
      orderId: proposed.id,
      requestId: 'req-lamp-1',
      actor: { kind: 'owner' },
    })

    let doubleSubmitBlocked = false
    try {
      await store1.submitPurchase({
        orderId: proposed.id,
        requestId: 'req-lamp-2',
        actor: { kind: 'owner' },
      })
    } catch {
      doubleSubmitBlocked = true
    }

    // Restart with a fresh store instance reading the same private directory.
    const store2 = createMoneyStore({ dataDir: dir, now: () => '2026-12-24T12:05:00.000Z' })
    const recovered = await store2.checkOrderStatus(proposed.id)

    await store2.recordOrderRefund(proposed.id, {
      action: 'start_return',
      expectedRefundMinor: 9000,
      excludedShippingMinor: 900,
    })
    const first = await store2.recordOrderRefund(proposed.id, {
      action: 'post_credit',
      creditMinor: 6000,
      providerEventId: 'evt-60',
    })
    const second = await store2.recordOrderRefund(proposed.id, {
      action: 'post_credit',
      creditMinor: 3000,
      providerEventId: 'evt-30',
    })
    const duplicate = await store2.recordOrderRefund(proposed.id, {
      action: 'post_credit',
      creditMinor: 3000,
      providerEventId: 'evt-30',
    })

    const finalOrder = duplicate.order
    const finalCostMinor = finalOrder.pricing.totalMinor - finalOrder.returns.receivedRefundMinor

    assert({
      given: 'an interrupted checkout recovered after restart followed by partial and duplicate refund credits',
      should: 'block double submission, recover one verified order, and keep final cost at $9.00',
      actual: [
        submitted.state,
        submitted.reservation.active,
        doubleSubmitBlocked,
        recovered.state,
        recovered.merchant.receiptStatus,
        first.deduplicated,
        second.deduplicated,
        duplicate.deduplicated,
        finalOrder.returns.receivedRefundMinor,
        finalCostMinor,
      ],
      expected: ['unconfirmed', true, true, 'confirmed', 'verified', false, false, true, 9000, 900],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Observe Only simulation evaluates thresholds, approve-none vs approve-all, and competing commitments', () => {
  const proposals = sampleObserveOnlyProposals()

  const at75 = runObserveOnlySimulation(
    {
      currency: 'USD',
      autoApproveUpToMinor: 7500,
      perOrderCapMinor: 10000,
      monthlyCapMinor: 90000,
      openingCommitmentsMinor: 0,
      allowedSellers: ['Atlas Market', 'Beacon Supply'],
      allowedRecipients: ['Home'],
    },
    proposals,
    'sample',
  )

  const at90 = runObserveOnlySimulation(
    {
      currency: 'USD',
      autoApproveUpToMinor: 9000,
      perOrderCapMinor: 10000,
      monthlyCapMinor: 90000,
      openingCommitmentsMinor: 0,
      allowedSellers: ['Atlas Market', 'Beacon Supply'],
      allowedRecipients: ['Home'],
    },
    proposals,
    'sample',
  )

  const withCompeting100 = runObserveOnlySimulation(
    {
      currency: 'USD',
      autoApproveUpToMinor: 7500,
      perOrderCapMinor: 10000,
      monthlyCapMinor: 90000,
      openingCommitmentsMinor: 10000,
      allowedSellers: ['Atlas Market', 'Beacon Supply'],
      allowedRecipients: ['Home'],
    },
    proposals,
    'sample',
  )

  const ninetyTwoRow = withCompeting100.rows.find((r) => r.proposal.deliveredMinor === 9200)

  assert({
    given: 'the 15-proposal household batch at $75, at $90, and with a $100 competing commitment',
    should: 'produce exact counts/totals and stop the $92 order when only $45 remains under the shared cap',
    actual: [
      at75.counts,
      at75.totals.withinRulesMinor,
      at75.totals.approveAllMinor,
      at75.totals.remainingApproveAllMinor,
      at90.counts.within_rules,
      at90.counts.needs_review,
      at90.totals.withinRulesMinor,
      ninetyTwoRow?.outcome,
      ninetyTwoRow?.remainingAfterApproveAllMinor,
    ],
    expected: [
      { within_rules: 9, needs_review: 3, blocked: 2, missing_evidence: 1 },
      58500,
      84700,
      5300,
      11,
      1,
      75500,
      'blocked',
      4500,
    ],
  })
})

test('Sales last-item race sells once, payout reconciles $120 -> $4 fee -> $20 reserve -> $96 deposit, and Things You Own blocks lending sales', async () => {
  const dir = await tempDir('sky-money-sales-')
  try {
    const store = createMoneyStore({ dataDir: dir, now: () => '2026-12-24T13:00:00.000Z' })
    const listing = await store.saveListing({
      owner: 'business',
      title: 'Limited Print',
      description: 'Signed archival print',
      price: { currency: 'USD', minor: 12000 },
      availableQty: 1,
      status: 'published',
    })

    const results = await Promise.allSettled([
      store.createSaleOrder({
        listingId: listing.id,
        buyerName: 'Buyer One',
        feeMinor: 400,
        reserveHeldMinor: 2000,
        eventId: 'evt-sale-1',
      }),
      store.createSaleOrder({
        listingId: listing.id,
        buyerName: 'Buyer Two',
        feeMinor: 400,
        reserveHeldMinor: 2000,
        eventId: 'evt-sale-2',
      }),
    ])
    const succeeded = results.filter(
      (
        r,
      ): r is PromiseFulfilledResult<{
        order: Awaited<ReturnType<typeof store.createSaleOrder>>['order']
        deduplicated: boolean
      }> => r.status === 'fulfilled',
    )
    const rejected = results.filter((r) => r.status === 'rejected')

    const replay = await store.createSaleOrder({
      listingId: listing.id,
      buyerName: 'Buyer One',
      feeMinor: 400,
      reserveHeldMinor: 2000,
      eventId: succeeded[0]!.value.order.buyerName === 'Buyer One' ? 'evt-sale-1' : 'evt-sale-2',
    })

    const payout = await store.recordSalePayout({
      owner: 'business',
      destinationLabel: 'Business Checking',
      saleOrderIds: [succeeded[0]!.value.order.id],
    })
    const deposited = await store.markPayoutDeposited(payout.id)

    // Things You Own: lent camera cannot be listed until returned.
    const camera = await store.saveOwnedItem({ name: 'Film Camera', ownerKind: 'personal' })
    await store.lendOwnedItem(camera.id, { borrowerName: 'Jane Doe', borrowerPersonSlug: 'jane-doe' })
    let blockedWhileLent = false
    try {
      await store.draftListingFromOwnedItem(camera.id, 40000)
    } catch {
      blockedWhileLent = true
    }
    await store.returnOwnedItemLoan(camera.id)
    const drafted = await store.draftListingFromOwnedItem(camera.id, 40000)

    assert({
      given: 'two buyers racing for the last print, a replayed payment event, payout matching, and a lent camera',
      should: 'sell the last unit once, deduplicate replay, match $96 net payout, and block resale until loan return',
      actual: [
        succeeded.length,
        rejected.length,
        replay.deduplicated,
        payout.grossMinor,
        payout.feeMinor,
        payout.reserveMinor,
        deposited.netMinor,
        deposited.status,
        blockedWhileLent,
        drafted.status,
      ],
      expected: [1, 1, true, 12000, 400, 2000, 9600, 'deposited', true, 'draft'],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Agent broker enforces purchasing grants, shared profile caps, review thresholds, and privacy boundaries', async () => {
  const dir = await tempDir('sky-money-broker-')
  try {
    const ownerDir = path.join(dir, 'owner')
    const agentRoot = path.join(dir, 'agents', 'household')
    const money = createMoneyStore({ dataDir: path.join(dir, 'money'), now: () => '2026-12-24T14:00:00.000Z' })

    const wallet = await money.createWallet({
      owner: 'personal',
      kind: 'card_issuer',
      provider: 'simulated',
      label: 'Simulated Exact-Cent Issuer',
      maskedIdentity: 'SIM •••• 9999',
      environment: 'test',
    })
    const address = await money.saveDeliveryAddress({
      personSlug: 'jane-doe',
      personName: 'Jane Doe',
      label: 'Home',
      recipientLine: 'Jane Doe',
      line1: '123 Secret Street',
      locality: 'Austin',
      region: 'TX',
      postalCode: '78701',
      country: 'United States',
    })
    const profile = await money.savePurchasingProfile({
      owner: 'personal',
      name: 'Personal',
      isDefault: true,
      walletId: wallet.id,
      defaultAddressId: address.id,
      monthlyCapMinor: 10000,
      currency: 'USD',
    })

    // Register a minimal fake agent host binding for broker dispatch testing.
    const registration = 'reg-household-1'
    const binding: Binding = {
      binary: '',
      key: 'household',
      registration,
      owner: ownerDir,
      roots: {
        DIR_BASE: path.join(agentRoot, 'notebook'),
        DIR_USER_DATA: path.join(agentRoot, 'data'),
        DIR_SKY_LOCAL: path.join(agentRoot, 'local'),
      },
    }
    const host = createAgentsHost({
      DIR_SKY_LOCAL: ownerDir,
      agentRoots: () => binding.roots,
    })
    // Override withAgent so the unit test doesn't require SmolVM.
    host.withAgent = async (_key, run) =>
      run({
        key: 'household',
        name: 'Household',
        role: 'Shopper',
        timezone: 'UTC',
        port: 49999,
        registration,
        status: 'running',
        workPolicy: { version: 1, autonomous: true, automaticCheckout: true },
        createdAt: '2026-12-24T00:00:00.000Z',
      } as never)

    const service = broker(host, binding, undefined, undefined, money)

    // 1. Default grant is Off — proposing fails.
    const offAttempt = await service.request({
      op: 'purchasing.propose',
      requestId: 'req-off',
      listing: {
        url: 'https://store.example.com/soap',
        seller: 'Atlas Market',
        product: 'Dish Soap',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 2000 },
      },
    })

    // 2. Grant Propose only — proposing succeeds, purchasing is blocked.
    await money.saveAgentGrant('household', { level: 'propose' })
    const propRes = await service.request({
      op: 'purchasing.propose',
      requestId: 'req-prop-1',
      listing: {
        url: 'https://store.example.com/soap',
        seller: 'Atlas Market',
        product: 'Dish Soap',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 2000 },
      },
    })
    const buyWhileProposeOnly = await service.request({
      op: 'purchasing.purchase',
      requestId: 'req-buy-blocked',
      orderRef: propRes.reference!,
      quoteRevision: 1,
    })

    // 3. Grant Buy within limits ($50 auto, $80 hard cap, $100 profile monthly cap).
    await money.saveAgentGrant('household', {
      level: 'buy_within_limits',
      profileId: profile.id,
      perOrderCapMinor: 8000,
      monthlyCapMinor: 10000,
      autoApproveUpToMinor: 5000,
      allowedSellers: ['Atlas Market'],
    })

    const quoted = await service.request({
      op: 'purchasing.quote',
      orderRef: propRes.reference!,
      deliveryAddressId: address.id,
    })
    // $20 <= $50 auto threshold -> auto-confirms!
    const autoBought = await service.request({
      op: 'purchasing.purchase',
      requestId: 'req-buy-auto',
      orderRef: propRes.reference!,
      quoteRevision: (quoted.order as { revision: number }).revision,
    })

    // 4. $65 order (> $50 auto threshold, <= $80 hard cap) -> routes to needs_review!
    const propReview = await service.request({
      op: 'purchasing.propose',
      requestId: 'req-prop-2',
      listing: {
        url: 'https://store.example.com/filter',
        seller: 'Atlas Market',
        product: 'Water Filter',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 6500 },
      },
    })
    const quotedReview = await service.request({ op: 'purchasing.quote', orderRef: propReview.reference! })
    const reviewPurchase = await service.request({
      op: 'purchasing.purchase',
      requestId: 'req-buy-review',
      orderRef: propReview.reference!,
      quoteRevision: (quotedReview.order as { revision: number }).revision,
    })

    // Verify private street address NEVER leaks in broker responses!
    const serialized = JSON.stringify([propRes, quoted, autoBought, reviewPurchase])

    assert({
      given: 'an agent progressing from Off to Propose to Buy within limits via the host broker',
      should:
        'enforce every boundary, auto-buy within threshold, route above threshold to review, and never leak street addresses',
      actual: [
        offAttempt.ok,
        propRes.ok,
        buyWhileProposeOnly.state,
        autoBought.state,
        reviewPurchase.state,
        serialized.includes('123 Secret Street'),
      ],
      expected: [false, true, 'blocked', 'confirmed', 'needs_review', false],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Privacy.com v1 API client uses official plural endpoints, supports whole-dollar ceiling, recovery, close, and transaction reconciliation', async () => {
  const requests: Array<{ method: string; url: string; body?: Record<string, unknown> }> = []
  const client = createPrivacyApiClient(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined
    requests.push({ method, url, body })

    if (method === 'GET' && url.endsWith('/funding_sources')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              token: 'fund-chk-1',
              type: 'DEPOSITORY_CHECKING',
              nickname: 'Primary Checking',
              last_four: '4821',
              state: 'ENABLED',
            },
          ],
        }),
        { status: 200 },
      )
    }
    if (method === 'POST' && url.endsWith('/cards')) {
      return new Response(
        JSON.stringify({
          token: 'card-tok-1',
          last_four: '9140',
          state: 'OPEN',
          pan: '4111111111119140',
          cvv: '776',
          exp_month: '06',
          exp_year: '2029',
        }),
        { status: 200 },
      )
    }
    if (method === 'GET' && url.includes('/cards?')) {
      return new Response(
        JSON.stringify({
          data: [
            { token: 'card-tok-1', memo: '[sky:abc12345] Atlas', last_four: '9140', state: 'OPEN', spend_limit: 3300 },
          ],
        }),
        { status: 200 },
      )
    }
    if (method === 'PATCH' && url.endsWith('/cards/card-tok-1')) {
      return new Response(JSON.stringify({ token: 'card-tok-1', state: 'CLOSED' }), { status: 200 })
    }
    if (method === 'GET' && url.includes('/transactions?card_token=card-tok-1')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              token: 'tx-1',
              card_token: 'card-tok-1',
              amount: 3246,
              authorization_amount: 3246,
              status: 'SETTLED',
              result: 'APPROVED',
              merchant: { descriptor: 'ATLAS STORE' },
              created: '2026-12-24T15:00:00Z',
            },
          ],
        }),
        { status: 200 },
      )
    }
    return new Response('{}', { status: 404 })
  })

  const sources = await client.listFundingSources('priv_test_12345678')
  const strictFail = await client.createSingleUseCard('priv_test_12345678', {
    amountMinor: 3246,
    currency: 'USD',
    memo: '[sky:abc12345] Atlas',
    fundingToken: 'fund-chk-1',
    allowWholeDollarCeiling: false,
  })
  const ceilingOk = await client.createSingleUseCard('priv_test_12345678', {
    amountMinor: 3246,
    currency: 'USD',
    memo: '[sky:abc12345] Atlas',
    fundingToken: 'fund-chk-1',
    allowWholeDollarCeiling: true,
  })
  const found = await client.findCardByMemo('priv_test_12345678', '[sky:abc12345]')
  const txs = await client.listTransactions('priv_test_12345678', { cardToken: 'card-tok-1' })
  const closed = await client.closeCard('priv_test_12345678', 'card-tok-1')

  const redacted = redactCardSecrets('Card 4111 1111 1111 9140 or 4111111111119140 cvv 776 failed', ceilingOk.secret!)

  assert({
    given: 'Privacy.com v1 API calls and card secret redaction',
    should:
      'hit official plural endpoints, enforce whole-dollar spend_limit, reconcile transactions, close cards, and redact secrets',
    actual: [
      sources.ok && sources.sources[0]?.accountName,
      strictFail.ok,
      strictFail.unsupported,
      ceilingOk.ok,
      ceilingOk.cardLimitMinor,
      ceilingOk.secret?.pan.slice(-4),
      requests.find((r) => r.method === 'POST')?.body?.spend_limit,
      found.ok && found.card?.token,
      txs.ok && txs.transactions[0]?.amountMinor,
      closed.ok,
      redacted.includes('4111111111119140') || redacted.includes('776'),
    ],
    expected: ['Primary Checking', false, true, true, 3300, '9140', 3300, 'card-tok-1', 3246, true, false],
  })
})

test('Agent one-shot purchasing.buy issues Privacy single-use card, runs checkout, closes card on price jump, and never leaks PAN/CVV', async () => {
  const dir = await tempDir('sky-money-one-shot-')
  try {
    const closedCards: string[] = []
    const secrets = new TestSecretsProvider()
    const privacyClient = createPrivacyApiClient(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (method === 'GET' && url.endsWith('/funding_sources')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                token: 'fund-1',
                type: 'DEPOSITORY_CHECKING',
                account_name: 'Checking',
                last_four: '4821',
                state: 'ENABLED',
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (method === 'POST' && url.endsWith('/cards')) {
        return new Response(
          JSON.stringify({
            token: 'priv-card-live-1',
            last_four: '8821',
            state: 'OPEN',
            pan: '4555666677778821',
            cvv: '918',
            exp_month: '09',
            exp_year: '2029',
          }),
          { status: 200 },
        )
      }
      if (method === 'PATCH' && url.includes('/cards/')) {
        closedCards.push(url.split('/').pop() ?? '')
        return new Response(JSON.stringify({ state: 'CLOSED' }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
    const privacy = createPrivacyConnectionHost(secrets, privacyClient)
    const saved = await privacy.saveKey('priv_live_test_key_9999')
    if (!saved.ok) throw new Error('expected key save')

    let nextBehavior: 'confirm' | 'price_jump' = 'confirm'
    const store = createMoneyStore({
      dataDir: path.join(dir, 'money'),
      privacy,
      now: () => '2026-12-24T16:00:00.000Z',
      checkout: async ({ card }) => {
        if (nextBehavior === 'price_jump') {
          return { status: 'price_changed', newTotalMinor: 4900, message: 'Shipping increased by $10.' }
        }
        return {
          status: 'confirmed',
          orderNumber: 'STORE-7721',
          receiptRef: 'web-store-7721',
          message: `Confirmed via card ending ${card.pan.slice(-4)}`,
        }
      },
    })

    const wallets = await store.syncPrivacySources(saved.sources)
    const profile = await store.savePurchasingProfile({
      owner: 'personal',
      name: 'Everyday',
      walletId: wallets[0]!.id,
      monthlyCapMinor: 50000,
      allowWholeDollarCeiling: true,
    })
    await store.saveAgentGrant('shopper', {
      level: 'buy_within_limits',
      profileId: profile.id,
      perOrderCapMinor: 10000,
      monthlyCapMinor: 20000,
      autoApproveUpToMinor: 5000,
      allowedSellers: ['Atlas Store'],
    })

    const ownerDir = path.join(dir, 'owner')
    const agentRoot = path.join(dir, 'agent')
    const registration = 'reg-shopper-2'
    const binding: Binding = {
      key: 'shopper',
      registration,
      owner: ownerDir,
      roots: {
        DIR_BASE: path.join(agentRoot, 'notebook'),
        DIR_USER_DATA: path.join(agentRoot, 'data'),
        DIR_SKY_LOCAL: path.join(agentRoot, 'local'),
      },
      binary: '/bin/true',
      moneyDir: path.join(dir, 'money'),
    }
    const host = createAgentsHost({
      DIR_SKY_LOCAL: ownerDir,
      agentRoots: () => binding.roots,
    })
    host.withAgent = async (_key, run) =>
      run({
        key: 'shopper',
        name: 'Shopper',
        role: 'Buyer',
        timezone: 'UTC',
        port: 19901,
        registration,
        status: 'running',
        workPolicy: { version: 1, autonomous: true, automaticCheckout: true },
        createdAt: '2026-12-24T00:00:00.000Z',
      } as never)
    const service = broker(host, binding, undefined, undefined, store)

    const bought = await service.request({
      op: 'purchasing.buy',
      requestId: 'buy-cable-1',
      listing: {
        url: 'https://atlas.example.com/checkout/cable',
        seller: 'Atlas Store',
        product: 'USB-C Cable',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 2499 },
      },
      taxMinor: 200,
    })

    nextBehavior = 'price_jump'
    const jumped = await service.request({
      op: 'purchasing.buy',
      requestId: 'buy-lamp-2',
      listing: {
        url: 'https://atlas.example.com/checkout/lamp',
        seller: 'Atlas Store',
        product: 'Mini Lamp',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 3900 },
      },
    })

    const persisted = await store.read((s) => JSON.stringify(s))
    const brokerDump = JSON.stringify([bought, jumped])

    assert({
      given: 'one-shot purchasing.buy calls on a live Privacy-backed profile',
      should: 'confirm within limits, close unused card on price jump, and never persist or leak card PAN/CVV',
      actual: [
        bought.ok,
        bought.state,
        (bought.order as { orderNumber?: string } | undefined)?.orderNumber,
        jumped.state,
        closedCards,
        persisted.includes('4555666677778821') || persisted.includes('918'),
        brokerDump.includes('4555666677778821') || brokerDump.includes('918'),
      ],
      expected: [true, 'confirmed', 'STORE-7721', 'needs_review', ['priv-card-live-1'], false, false],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Approve every purchase routes all requests to review and Buy automatically asks instead of blocking outside auto rules', async () => {
  const dir = await tempDir('sky-money-approval-rules-')
  try {
    const ownerDir = path.join(dir, 'owner')
    const agentRoot = path.join(dir, 'agent-buyer')
    const registration = 'reg-approval-rules'
    const store = createMoneyStore({ dataDir: path.join(dir, 'money'), now: () => '2026-12-24T17:00:00.000Z' })
    const wallet = await store.createWallet({
      owner: 'personal',
      kind: 'card_issuer',
      provider: 'simulated',
      label: 'Test Issuer',
      maskedIdentity: 'SIM •••• 1111',
      environment: 'test',
    })
    const homeAddr = await store.saveDeliveryAddress({
      personSlug: 'jane-doe',
      personName: 'Jane Doe',
      label: 'Home',
      recipientLine: 'Jane Doe',
      line1: '100 Main St',
      locality: 'Springfield',
      postalCode: '62701',
      country: 'United States',
    })
    const officeAddr = await store.saveDeliveryAddress({
      personSlug: 'jane-doe',
      personName: 'Jane Doe',
      label: 'Office',
      recipientLine: 'Jane Doe',
      line1: '200 Market St',
      locality: 'Springfield',
      postalCode: '62702',
      country: 'United States',
    })
    const profile = await store.savePurchasingProfile({
      owner: 'personal',
      name: 'Everyday',
      walletId: wallet.id,
      defaultAddressId: homeAddr.id,
      monthlyCapMinor: 10000,
    })

    const binding: Binding = {
      key: 'buyer',
      registration,
      owner: ownerDir,
      roots: {
        DIR_BASE: path.join(agentRoot, 'notebook'),
        DIR_USER_DATA: path.join(agentRoot, 'data'),
        DIR_SKY_LOCAL: path.join(agentRoot, 'local'),
      },
      binary: '/bin/true',
      moneyDir: path.join(dir, 'money'),
    }
    const host = createAgentsHost({
      DIR_SKY_LOCAL: ownerDir,
      agentRoots: () => binding.roots,
    })
    host.withAgent = async (_key, run) =>
      run({
        key: 'buyer',
        name: 'Buyer',
        role: 'Assistant',
        timezone: 'UTC',
        port: 19902,
        registration,
        status: 'running',
        workPolicy: { version: 1, autonomous: true, automaticCheckout: true },
        createdAt: '2026-12-24T00:00:00.000Z',
      } as never)
    const service = broker(host, binding, undefined, undefined, store)

    // 1. Approve every purchase (even with no profile and leftover cap/store values) -> ALWAYS asks for approval.
    await store.saveAgentGrant('buyer', {
      level: 'execute_review',
      profileId: undefined,
      perOrderCapMinor: 1000,
      monthlyCapMinor: 1000,
      allowedSellers: ['Only Store'],
      allowedRecipients: [homeAddr.id],
    })
    const approveAny = await service.request({
      op: 'purchasing.buy',
      requestId: 'approve-all-1',
      listing: {
        url: 'https://other.example.com/chair',
        seller: 'Different Store',
        product: 'Desk Chair',
        quantity: 1,
        observedPrice: { currency: 'EUR', minor: 25000 },
      },
      deliveryAddressId: officeAddr.id,
    })

    // 2. Buy automatically with direct walletId + defaultAddressId (no Purchasing Profile required!):
    // rules match -> confirmed; outside store/address/threshold/monthly -> needs_review; over hard block -> blocked.
    await store.saveAgentGrant('buyer', {
      level: 'buy_within_limits',
      profileId: undefined,
      walletId: wallet.id,
      defaultAddressId: homeAddr.id,
      autoApproveUpToMinor: 4000,
      monthlyCapMinor: 6000,
      perOrderCapMinor: 15000,
      allowedSellers: ['Atlas Store'],
      allowedRecipients: [homeAddr.id],
    })

    const autoOk = await service.request({
      op: 'purchasing.buy',
      requestId: 'auto-ok-1',
      listing: {
        url: 'https://atlas.example.com/notebook',
        seller: 'Atlas Store',
        product: 'Paper Pack',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 3500 },
      },
      deliveryAddressId: homeAddr.id,
    })

    const otherStore = await service.request({
      op: 'purchasing.buy',
      requestId: 'auto-store-2',
      listing: {
        url: 'https://beacon.example.com/pens',
        seller: 'Beacon Supply',
        product: 'Pen Set',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 1500 },
      },
      deliveryAddressId: homeAddr.id,
    })

    const otherAddress = await service.request({
      op: 'purchasing.buy',
      requestId: 'auto-addr-3',
      listing: {
        url: 'https://atlas.example.com/stand',
        seller: 'Atlas Store',
        product: 'Laptop Stand',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 2000 },
      },
      deliveryAddressId: officeAddr.id,
    })

    const overMonthly = await service.request({
      op: 'purchasing.buy',
      requestId: 'auto-budget-4',
      listing: {
        url: 'https://atlas.example.com/mouse',
        seller: 'Atlas Store',
        product: 'Travel Mouse',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 3500 },
      },
      deliveryAddressId: homeAddr.id,
    })

    const overHardBlock = await service.request({
      op: 'purchasing.buy',
      requestId: 'auto-block-5',
      listing: {
        url: 'https://atlas.example.com/monitor',
        seller: 'Atlas Store',
        product: 'Studio Display',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 20000 },
      },
      deliveryAddressId: homeAddr.id,
    })

    // 3. Monthly-budget-only auto-buy (autoApproveUpToMinor = null, monthlyCapMinor = 5000).
    await store.saveAgentGrant('buyer', {
      level: 'buy_within_limits',
      profileId: profile.id,
      autoApproveUpToMinor: null,
      monthlyCapMinor: 5000,
      perOrderCapMinor: null,
      allowedSellers: [],
      allowedRecipients: [],
    })
    const monthlyOnlyOk = await service.request({
      op: 'purchasing.buy',
      requestId: 'auto-monthly-only-6',
      listing: {
        url: 'https://any.example.com/cable',
        seller: 'Any Store',
        product: 'Short Cable',
        quantity: 1,
        observedPrice: { currency: 'USD', minor: 1000 },
      },
      deliveryAddressId: officeAddr.id,
    })

    const needsYou = await moneyRows(store)

    assert({
      given: 'Approve every purchase and Buy automatically rules evaluated through the broker',
      should:
        'queue every request in Approve every purchase, ask instead of blocking outside auto rules, block only above hard cap, surface approvals in Needs You, and allow monthly-budget-only auto-buy',
      actual: [
        approveAny.state,
        autoOk.state,
        otherStore.state,
        otherStore.reason,
        otherAddress.state,
        otherAddress.reason,
        overMonthly.state,
        overMonthly.reason,
        overHardBlock.state,
        overHardBlock.reason,
        monthlyOnlyOk.state,
        needsYou.length,
      ],
      expected: [
        'needs_review',
        'confirmed',
        'needs_review',
        'seller_outside_auto_rules',
        'needs_review',
        'recipient_outside_auto_rules',
        'needs_review',
        'budget_outside_auto_rules',
        'blocked',
        'order_cap_exceeded',
        'confirmed',
        4,
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
