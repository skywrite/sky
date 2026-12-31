import { randomUUID } from 'node:crypto'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { resolveEffectiveAuthority } from './budget.ts'
import {
  cardHoldsFunds,
  cardInput,
  shippingDetails as shippingFields,
  type CardDecision,
  type CardInput,
  type CardSummary,
  type OwnerCard,
} from './cardProtocol.ts'
import { allocateReadableId } from './format.ts'
import type { PrivacyConnectionHost } from './providers.ts'
import { MoneyError } from './store.ts'
import type { AgentCard, MoneyState } from './types.ts'
import { extractGrantAllowedDomains, hostnameMatchesAllowedDomain, validatePublicHttpsUrl } from './urlGuard.ts'

type Scope = { key: string; registration: string }
type Access = <T>(fn: (state: MoneyState) => T | Promise<T>) => Promise<T>
const belongs = (c: AgentCard, scope: Scope) => c.agentKey === scope.key && c.registration === scope.registration
const after = (now: string, minutes: number) => Instant.from(now).add({ minutes }).toString()
const due = (now: string, at: string) => Instant.compare(Instant.from(now), Instant.from(at)) >= 0
const memo = (attempt: string) => '[sky-card:' + attempt + ']'

function lookup(s: MoneyState, scope: Scope, id: string) {
  const card = s.agentCards.find((c) => c.id === id && belongs(c, scope))
  if (!card) throw new MoneyError('This payment request is unavailable.', 404)
  return card
}

function summary({ id, focus, amountMinor, ceilingMinor, status }: AgentCard): CardSummary {
  return { id, focus, amountMinor, ceilingMinor, status }
}
function owner(c: AgentCard): OwnerCard {
  return { ...summary(c), funding: c.funding, lastFour: c.lastFour, checkoutOrigin: c.checkoutOrigin, error: c.error }
}

// Both quoting delivery and paying must respect the same live checkout restrictions.
function checkoutAccess(s: MoneyState, key: string, origin: string | undefined, now: string) {
  const grant = s.agentGrants.find((g) => g.agentKey === key)
  const authority = resolveEffectiveAuthority(s, key, now)
  if (!grant || !authority.canExecute)
    throw new MoneyError('Enable purchasing for this agent in Money and check for paused access.', 403)
  const profile = grant.profileId ? s.purchasingProfiles.find((p) => p.id === grant.profileId) : undefined
  const wallet = s.wallets.find((w) => w.id === authority.walletId)
  if (
    (grant.profileId && !profile) ||
    (profile && !profile.allowedUses.includes('one_time_purchase')) ||
    (wallet?.agentKey && wallet.agentKey !== key)
  )
    throw new MoneyError('Check this agent’s purchasing profile and payment method in Money.', 403)
  const domain = origin && validatePublicHttpsUrl(origin)
  if (origin !== undefined && (!domain || domain.origin !== origin))
    throw new MoneyError('Use the exact public HTTPS checkout origin.', 400)
  const { allowedDomains, sellerNames } = extractGrantAllowedDomains(grant)
  if (
    grant.assignmentScope ||
    grant.allowedRecipients.length ||
    sellerNames.length ||
    ((grant.allowedSellers.length || grant.allowedSellerDomains?.length) &&
      (!domain || !allowedDomains.some((d) => hostnameMatchesAllowedDomain(domain.hostname, d))))
  )
    throw new MoneyError('These spending rules need more than a card amount. Use an itemized proposal in Money.', 403)
  return { grant, profile, wallet, authority }
}

/** Authorization always belongs to the owner. Recheck the actual issuer ceiling under the Money lock. */
function terms(
  s: MoneyState,
  key: string,
  amount: number,
  origin: string | undefined,
  now: string,
  existing?: AgentCard,
) {
  const { grant, profile, wallet, authority } = checkoutAccess(s, key, origin, now)
  if (
    !wallet ||
    wallet.provider !== 'privacy' ||
    wallet.environment !== 'live' ||
    wallet.connectionStatus !== 'connected' ||
    wallet.pausedLocally ||
    !wallet.supportedActions.includes('issue_card') ||
    authority.currency !== 'USD'
  )
    throw new MoneyError('Choose a connected USD Privacy payment method for this agent in Money.', 403)
  if (
    existing &&
    (existing.grantRevision !== grant.revision ||
      existing.walletId !== wallet.id ||
      existing.profileId !== profile?.id ||
      existing.profileRevision !== profile?.revision ||
      existing.funding !== wallet.maskedIdentity)
  )
    throw new MoneyError('Payment settings changed. Decline this request and request a new card.')
  const ceilingMinor = Math.ceil(amount / 100) * 100
  if (ceilingMinor !== amount && profile?.allowWholeDollarCeiling === false)
    throw new MoneyError('This profile does not allow rounding the card limit up to a whole dollar.', 403)
  if (grant.perOrderCapMinor !== null && ceilingMinor > grant.perOrderCapMinor)
    throw new MoneyError('The card limit exceeds the per-order cap.', 403)
  if (
    !existing?.attempt &&
    authority.effectiveRemainingMinor !== null &&
    ceilingMinor > authority.effectiveRemainingMinor
  )
    throw new MoneyError('The card limit exceeds the available budget.', 403)
  return { profile, grant, wallet, ceilingMinor }
}

export function agentCards(read: Access, mutate: Access, now: () => string, privacy?: PrivacyConnectionHost) {
  // The merchant needs a destination to calculate tax and shipping before a total exists.
  // Never choose a preferred address from the owner's address book or accept a guest-supplied ID.
  async function shippingDetails(scope: Scope, checkoutOrigin: string) {
    return read((s) => {
      if (!checkoutOrigin) throw new MoneyError('Use the exact public HTTPS checkout origin.', 400)
      const { grant, profile } = checkoutAccess(s, scope.key, checkoutOrigin, now())
      const id = grant.defaultAddressId ?? profile?.defaultAddressId
      const address = id && s.deliveryAddresses.find((entry) => entry.id === id)
      const fields = shippingFields.safeParse(address)
      if (!fields.success)
        throw new MoneyError(
          'Choose a checkout contact with a complete shipping address for this agent in Money → Agents.',
          403,
        )
      return fields.data
    })
  }

  async function request(scope: Scope & { name?: string }, input: CardInput) {
    const { reference, amountMinor, focus, slug, checkoutOrigin } = cardInput.parse(input)
    return mutate((s) => {
      const same = s.agentCards.filter((c) => belongs(c, scope) && c.slug === slug)
      const prior = same.find((c) => c.reference === reference)
      if (prior) {
        if (prior.amountMinor !== amountMinor || prior.focus !== focus || prior.checkoutOrigin !== checkoutOrigin)
          throw new MoneyError('This reference already has different terms. Withdraw the old request first.')
        return summary(prior)
      }
      if (same.some((c) => c.focus === focus && (c.status === 'pending' || cardHoldsFunds(c))))
        throw new MoneyError('A request for this item is still open. Check its status first.')
      const at = now()
      const { profile, grant, wallet, ceilingMinor } = terms(s, scope.key, amountMinor, checkoutOrigin, at)
      const c: AgentCard = {
        id: allocateReadableId(
          scope.key + ' Card',
          s.agentCards.map((v) => v.id),
          at,
        ),
        agentKey: scope.key,
        agentName: scope.name ?? scope.key,
        registration: scope.registration,
        slug,
        focus,
        reference,
        checkoutOrigin,
        walletId: wallet.id,
        funding: wallet.maskedIdentity,
        profileId: profile?.id,
        profileRevision: profile?.revision,
        grantRevision: grant.revision,
        amountMinor,
        ceilingMinor,
        status: 'pending',
        createdAt: at,
        updatedAt: at,
      }
      s.agentCards.push(c)
      return summary(c)
    })
  }

  async function list(scope: Scope, slug: string, current?: string) {
    return read((s) =>
      s.agentCards
        .filter((c) => belongs(c, scope) && c.slug === slug && (c.status === 'pending' || c.id === current))
        .map(owner),
    )
  }
  const status = (scope: Scope, id: string) => read((s) => summary(lookup(s, scope, id)))

  async function cancel(scope: Scope, id: string) {
    return mutate((s) => {
      const c = lookup(s, scope, id)
      if (c.status === 'pending') c.status = 'declined'
      else if (c.status === 'authorized') {
        c.status = 'closing'
        c.closeAt = now()
      } else throw new MoneyError('This request is no longer pending. Check its current status.')
      c.updatedAt = now()
      return summary(c)
    })
  }

  async function decide(scope: Scope, input: CardDecision) {
    const key = input.action === 'authorize' ? await privacy?.readKey() : undefined
    const reserved = await mutate((s) => {
      const c = lookup(s, scope, input.id)
      if (
        c.focus !== input.focus ||
        c.slug !== input.slug ||
        c.amountMinor !== input.amountMinor ||
        c.ceilingMinor !== input.ceilingMinor
      )
        throw new MoneyError('The displayed payment changed. Review the current request.')
      if (c.status !== 'pending') throw new MoneyError('This payment request was already handled. Refresh its status.')
      c.updatedAt = now()
      if (input.action === 'decline') {
        c.status = 'declined'
        return { card: c }
      }
      if (!privacy || !key) throw new MoneyError('Reconnect Privacy in Money before authorizing a card.')
      const { wallet } = terms(s, scope.key, c.amountMinor, c.checkoutOrigin, c.updatedAt, c)
      // No other tab or retry can issue this card once the reservation is durable.
      c.status = 'issuing'
      c.attempt = randomUUID()
      c.closeAt = after(c.updatedAt, 10)
      return { card: c, fundingToken: wallet.externalRef }
    })
    const c = reserved.card
    if (!c.attempt || !privacy || !key) return owner(c)
    const result = await privacy.client
      .createSingleUseCard(key, {
        amountMinor: c.amountMinor,
        currency: 'USD',
        allowWholeDollarCeiling: true,
        memo: memo(c.attempt),
        fundingToken: reserved.fundingToken,
      })
      .catch(() => undefined)
    return mutate((s) => {
      const current = lookup(s, scope, c.id)
      if (current.status !== 'issuing' || current.attempt !== c.attempt) return owner(current)
      current.updatedAt = now()
      if (
        result?.ok &&
        result.providerRef &&
        result.cardLimitMinor === current.ceilingMinor &&
        result.cardState === 'open'
      ) {
        current.providerRef = result.providerRef
        current.lastFour = result.cardLast4
        current.status = 'authorized'
      } else if (result && !result.ok && !result.unconfirmed) {
        current.status = 'failed'
        current.error = 'Privacy declined issuance. Check your payment method in Money before requesting a new card.'
      } else {
        current.status = 'uncertain'
        current.error = 'Sky is checking whether Privacy issued the card. Do not request another card.'
        current.providerRef = result?.providerRef
        current.closeAt = current.updatedAt
      }
      return owner(current)
    })
  }

  /** One protected transport response to the registered guest. Never put this in a tool result or activity. */
  async function claim(scope: Scope, id: string, origin: string, amountMinor: number) {
    const validate = (s: MoneyState) => {
      const c = lookup(s, scope, id)
      if (
        c.status !== 'authorized' ||
        !c.providerRef ||
        !c.closeAt ||
        due(now(), c.closeAt) ||
        !origin ||
        c.amountMinor !== amountMinor ||
        (c.checkoutOrigin && origin !== c.checkoutOrigin)
      )
        throw new MoneyError('No unused authorization matches this checkout.', 403)
      terms(s, scope.key, amountMinor, origin, now(), c)
      return c
    }
    const ref = await read((s) => validate(s).providerRef!)
    const key = await privacy?.readKey()
    if (!privacy || !key) throw new MoneyError('Privacy is disconnected.')
    const result = await privacy.client.getCard(key, ref)
    if (!result.ok || result.card.token !== ref || result.card.state !== 'open' || !result.card.secret)
      throw new MoneyError('Could not verify this card with Privacy.')
    const card = result.card
    await mutate((s) => {
      const c = validate(s)
      if (
        c.providerRef !== ref ||
        !card.singleUseLifetime ||
        card.spendLimitMinor !== c.ceilingMinor ||
        card.memo !== memo(c.attempt!)
      )
        throw new MoneyError('The issued card does not match this authorization.')
      c.status = 'released'
      c.updatedAt = now()
    })
    return card.secret!
  }

  /** Reconcile against the issuer even if the app, guest or owner's original HTTP request went away. */
  async function reconcile() {
    if (!privacy) return
    const at = now()
    const outstanding = await read((s) =>
      s.agentCards.filter(
        (c) =>
          cardHoldsFunds(c) &&
          c.attempt &&
          (c.status === 'released' ||
            c.status === 'uncertain' ||
            (c.closeAt && due(at, c.closeAt)) ||
            (c.status === 'issuing' && due(at, after(c.updatedAt, 1)))),
      ),
    )
    if (!outstanding.length) return
    const key = await privacy.readKey()
    if (!key) return
    for (const c of outstanding) {
      const ref = c.providerRef
      const found = ref
        ? await privacy.client.getCard(key, ref)
        : await privacy.client.findCardByMemo(key, memo(c.attempt!))
      if (!found.ok || !found.card || found.card.memo !== memo(c.attempt!) || (ref && found.card.token !== ref)) {
        if (c.status === 'issuing')
          await mutate((s) => {
            const entry = s.agentCards.find((v) => v.id === c.id)
            if (entry?.status === 'issuing') {
              entry.status = 'uncertain'
              entry.error = 'Issuance is unconfirmed. Check Privacy before requesting another card.'
            }
          })
        continue
      }
      const token = found.card.token
      if (found.card.state !== 'closed') {
        if (c.status === 'released' && c.closeAt && !due(at, c.closeAt)) continue
        const close = await privacy.client.closeCard(key, token)
        if (!close.ok) continue
      }
      const result = await privacy.client.listTransactions(key, { cardToken: token })
      if (!result.ok) continue
      const approved = result.transactions.filter(
        (t) =>
          t.cardToken === token && t.result === 'APPROVED' && !['VOIDED', 'DECLINED', 'REVERSED'].includes(t.status),
      )
      const charged = approved.reduce((sum, t) => sum + Math.max(0, t.amountMinor || t.authorizationAmountMinor), 0)
      await mutate((s) => {
        const current = s.agentCards.find((v) => v.id === c.id)
        if (!current || !cardHoldsFunds(current) || current.attempt !== c.attempt) return
        current.providerRef = token
        current.status = charged ? 'charged' : 'closed'
        current.chargedMinor = charged
        current.updatedAt = now()
        current.error = undefined
      })
    }
  }
  return { shippingDetails, request, status, cancel, list, decide, claim, reconcile }
}
