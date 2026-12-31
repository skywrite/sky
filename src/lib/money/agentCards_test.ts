import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { moneyRows } from '#service/handler/needsYou/money.ts'
import { assert, test } from '#test'
import { appCardFixture, cardScope as scope, exampleCard as request } from '#test/appCardFixture.ts'
import type { CardSummary } from './cardProtocol.ts'
import { MoneyError } from './store.ts'

const approve = ({ id, focus, amountMinor, ceilingMinor }: CardSummary) => ({
  action: 'authorize' as const,
  slug: request.slug,
  id,
  focus,
  amountMinor,
  ceilingMinor,
})

async function blocked(promise: Promise<unknown>) {
  try {
    await promise
    return false
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error
    return true
  }
}

async function fixture(run: (f: Awaited<ReturnType<typeof appCardFixture>>) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'sky-app-card-'))
  try {
    await run(await appCardFixture(dir))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('Card requests bind to registration, focus, exact terms and the current owner grant', () =>
  fixture(async ({ money, issuer }) => {
    const { cards } = money
    const first = await cards.request(scope, request)
    const decision = approve(first)
    const replacement = { ...scope, registration: 'new' }
    const rows = await moneyRows(money)
    assert({
      given: 'an app retry, a reused reference, a duplicate draft and an agent with a recycled key',
      should: 'return just one owner review and keep the request private to its original registration',
      actual: [
        await cards.request(scope, request),
        await blocked(cards.request(scope, { ...request, amountMinor: 480 })),
        await blocked(cards.request(scope, { ...request, reference: 'another' })),
        await blocked(cards.status(replacement, first.id)),
        await cards.list(replacement, request.slug),
        rows.map((row) => ('href' in row ? row.href : null)),
      ],
      expected: [first, true, true, true, [], ['/agents/atlas/apps/counter?focus=row%3A1']],
    })
    const rejected = await Promise.all([
      blocked(cards.decide(scope, { ...decision, amountMinor: 2455 })),
      blocked(cards.decide(scope, { ...decision, ceilingMinor: 2400 })),
      blocked(cards.decide(scope, { ...decision, focus: 'row:2' })),
      blocked(cards.decide(scope, { ...decision, slug: 'other' })),
    ])
    await money.setGlobalPause(true)
    const paused = await blocked(cards.decide(scope, decision))
    await money.setGlobalPause(false)
    await money.saveAgentGrant(scope.key, { perOrderCapMinor: 2499 })
    const changed = await blocked(cards.decide(scope, decision))
    await cards.decide(scope, { ...decision, action: 'decline' })
    assert({
      given: 'different terms, paused access, an intervening settings change and a cap below the rounded maximum',
      should: 'reject stale decisions and still let the owner decline without any issuance',
      actual: [
        rejected,
        paused,
        changed,
        await blocked(cards.request(scope, { ...request, reference: 'new' })),
        issuer.requests.length,
        await moneyRows(money),
      ],
      expected: [[true, true, true, true], true, true, true, 0, []],
    })
  }))

test('One issuer attempt and one private fill consume the rounded budget', () =>
  fixture(async ({ money, issuer }) => {
    const { cards } = money
    const first = await cards.request(scope, request)
    const next = await cards.request(scope, { ...request, reference: 'two', focus: 'row:2' })
    const decision = approve(first)
    const results = await Promise.allSettled([cards.decide(scope, decision), cards.decide(scope, decision)])
    const issued = issuer.requests[0]!
    const remaining = async () => (await money.getAgentGrant(scope.key)).authority.effectiveRemainingMinor
    assert({
      given: 'two tabs approving the same request and another request competing for budget',
      should: 'reserve the lifetime ceiling once, block the other request and persist no raw fields',
      actual: [
        results.filter((r) => r.status === 'fulfilled').length,
        await blocked(cards.decide(scope, approve(next))),
        issuer.requests.length,
        issued.type,
        issued.spend_limit,
        issued.spend_limit_duration,
        await remaining(),
        (await cards.status(scope, first.id)).status,
        JSON.stringify(results).includes('synthetic-'),
      ],
      expected: [1, true, 1, 'SINGLE_USE', 2500, 'FOREVER', 1500, 'authorized', false],
    })
    const claim = (origin = request.checkoutOrigin, amount = request.amountMinor) =>
      cards.claim(scope, first.id, origin, amount)
    await money.setGlobalPause(true)
    const paused = await blocked(claim())
    await money.setGlobalPause(false)
    const origin = await blocked(claim('https://another.example.org'))
    const total = await blocked(claim(request.checkoutOrigin, 2500))
    const claims = await Promise.allSettled([claim(), claim()])
    issuer.closed = true
    issuer.charged = 2456
    await cards.reconcile()
    assert({
      given: 'a changed checkout, paused spending, concurrent claims and then a confirmed charge',
      should: 'release the fields once and account only for the reported charge after closure',
      actual: [
        paused,
        origin,
        total,
        claims.filter((r) => r.status === 'fulfilled').length,
        (await cards.status(scope, first.id)).status,
        await remaining(),
        (await readFile(money.stateFile, 'utf8')).includes('synthetic-'),
      ],
      expected: [true, true, true, 1, 'charged', 1544, false],
    })
  }))

test('An ambiguous creation is recovered by its exact memo, never recreated', () =>
  fixture(async ({ money, issuer }) => {
    const { cards } = money
    issuer.lost = true
    const first = await cards.request(scope, request)
    const result = await cards.decide(scope, approve(first))
    const retry = await cards.request(scope, request)
    const duplicate = await blocked(cards.decide(scope, approve(first)))
    await cards.reconcile()
    assert({
      given: 'a provider failure after the card was created',
      should: 'keep the budget reserved until the unclaimed card is found and closed',
      actual: [
        result.status,
        retry.status,
        duplicate,
        issuer.requests.length,
        issuer.closed,
        (await cards.status(scope, first.id)).status,
        (await money.getAgentGrant(scope.key)).authority.effectiveRemainingMinor,
      ],
      expected: ['uncertain', 'uncertain', true, 1, true, 'closed', 4000],
    })
  }))

test('Unused card expiration works even with the app and guest gone', () =>
  fixture(async ({ money, issuer }) => {
    const { cards } = money
    const first = await cards.request(scope, request)
    await cards.decide(scope, approve(first))
    issuer.now = '2025-01-15T12:10:01Z'
    const expired = await blocked(cards.claim(scope, first.id, request.checkoutOrigin, request.amountMinor))
    await cards.reconcile()
    assert({
      given: 'an expired authorization without a claim',
      should: 'block the fill and close its card through the issuer',
      actual: [expired, issuer.closed, (await cards.status(scope, first.id)).status],
      expected: [true, true, 'closed'],
    })
  }))

test('Cards with unexpected issuer terms cannot reach the checkout', () =>
  fixture(async ({ money, issuer }) => {
    const { cards } = money
    const first = await cards.request(scope, request)
    await cards.decide(scope, approve(first))
    const issued = issuer.requests[0]!
    const rejected = () => blocked(cards.claim(scope, first.id, request.checkoutOrigin, request.amountMinor))
    issued.type = 'MERCHANT_LOCKED'
    const reusable = await rejected()
    issued.type = 'SINGLE_USE'
    issued.spend_limit_duration = 'TRANSACTION'
    const wrongDuration = await rejected()
    issued.spend_limit_duration = 'FOREVER'
    issued.spend_limit = 2600
    const wrongCap = await rejected()
    issued.spend_limit = 2500
    const withdrawn = await cards.cancel(scope, first.id)
    const canceled = await rejected()
    await cards.reconcile()
    assert({
      given: 'different issuer terms followed by withdrawal of an unused authorization',
      should: 'refuse each release and keep the reservation until issuer closure',
      actual: [
        reusable,
        wrongDuration,
        wrongCap,
        withdrawn.status,
        canceled,
        issuer.closed,
        (await cards.status(scope, first.id)).status,
      ],
      expected: [true, true, true, 'closing', true, true, 'closed'],
    })
  }))

test('Shipping quotes use current checkout permissions and the assigned address only', () =>
  fixture(async ({ money }) => {
    const lookup = (origin = request.checkoutOrigin) => money.cards.shippingDetails(scope, origin)
    const destination = {
      personSlug: 'jane-doe',
      personName: 'Jane Doe',
      label: 'Desk',
      recipientLine: 'Jane Doe',
      line1: '123 Example Street',
      locality: 'Sample City',
      postalCode: '00001',
      country: 'US',
    }
    const first = await money.saveDeliveryAddress(destination)
    const profile = await money.savePurchasingProfile({
      owner: 'personal',
      name: 'Office',
      defaultAddressId: first.id,
      monthlyCapMinor: null,
    })
    const unassigned = await blocked(lookup())
    await money.saveAgentGrant(scope.key, { profileId: profile.id })
    const fromProfile = await lookup()
    const second = await money.saveDeliveryAddress({ ...destination, label: 'Studio', line1: '456 Example Street' })
    await money.saveAgentGrant(scope.key, { defaultAddressId: second.id })
    const fromGrant = await lookup()
    await money.saveDeliveryAddress({ ...second, line1: '789 Example Street' })
    const updated = await lookup()
    assert({
      given: 'an unrelated profile, then an assigned profile, a direct selection and an edit',
      should: 'use the current selection and refuse missing, insecure, private or non-origin URLs',
      actual: [
        unassigned,
        fromProfile.line1,
        fromGrant.line1,
        updated.line1,
        await Promise.all(
          ['', 'http://shop.example.org', 'https://127.0.0.1', request.checkoutOrigin + '/cart'].map((origin) =>
            blocked(lookup(origin)),
          ),
        ),
      ],
      expected: [true, first.line1, second.line1, '789 Example Street', [true, true, true, true]],
    })
    await money.setGlobalPause(true)
    const paused = await blocked(lookup())
    await money.setGlobalPause(false)
    await money.saveAgentGrant(scope.key, { level: 'propose' })
    const proposeOnly = await blocked(lookup())
    await money.saveAgentGrant(scope.key, { level: 'execute_review', expiresAt: '2024-01-01' })
    const expired = await blocked(lookup())
    await money.saveAgentGrant(scope.key, { expiresAt: undefined })
    await money.saveDeliveryAddress({ ...second, line1: ' ' })
    const incomplete = await blocked(lookup())
    await money.deleteDeliveryAddress(second.id)
    const deleted = await blocked(lookup())
    await money.saveDeliveryAddress({ ...destination, label: second.label })
    assert({
      given: 'paused, proposal-only or expired access and an incomplete, deleted or replaced selection',
      should: 'deny release without substituting the profile or a new address with the same label',
      actual: [paused, proposeOnly, expired, incomplete, deleted, await blocked(lookup())],
      expected: [true, true, true, true, true, true],
    })
  }))

test('An agent keeps its selected checkout contact as the owner adds, updates and removes email', () =>
  fixture(async ({ money }) => {
    const existing = await money.saveDeliveryAddress({
      personSlug: 'jane-doe',
      personName: 'Jane Doe',
      label: 'Studio',
      recipientLine: 'Jane Doe',
      line1: '123 Example Street',
      locality: 'Sample City',
      postalCode: '00001',
      country: 'US',
    })
    await money.saveAgentGrant(scope.key, { defaultAddressId: existing.id })
    const lookup = () => money.cards.shippingDetails(scope, request.checkoutOrigin)
    const original = await lookup()
    const updated = await money.saveDeliveryAddress({ ...existing, email: ' orders@example.org ' })
    const assigned = await lookup()
    const fromPerson = await money.summaryForPerson('jane-doe')
    const invalid = await blocked(money.saveDeliveryAddress({ ...updated, email: 'invalid' }))
    const unchanged = await lookup()
    await money.saveDeliveryAddress({ ...updated, email: 'alternate@example.org' })
    const changed = await lookup()
    await money.saveDeliveryAddress({ ...updated, email: undefined })
    assert({
      given: 'an existing Money address with an inferred People slug and an active grant',
      should: 'keep its ID and grant, keep email private to Money, and never return a stale or invalid email',
      actual: [
        original.email,
        updated.id,
        assigned.email,
        fromPerson.addresses.length,
        invalid,
        unchanged.email,
        changed.email,
        await lookup(),
      ],
      expected: [
        undefined,
        existing.id,
        'orders@example.org',
        0,
        true,
        'orders@example.org',
        'alternate@example.org',
        original,
      ],
    })
  }))
