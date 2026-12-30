import { createSecret, updateEntry } from '#lib/secrets/marshal.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import type { PurchaseOrder, WalletRecord } from './types.ts'

export const PRIVACY_SECRET = { category: 'privacy', name: 'main' } as const

export interface PrivacyFundingSource {
  token: string
  type: 'DEPOSITORY_CHECKING' | 'DEPOSITORY_SAVINGS' | 'CARD_DEBIT' | string
  accountName: string
  lastFour: string
  state: string
}

export interface PrivacyStatus {
  connected: boolean
  tail?: string
  refused?: boolean
  error?: string
  fundingSources: PrivacyFundingSource[]
  checkedAt?: string
}

/** Transient in-memory credentials. Only the authorized checkout helper receives them, never storage, logs or models. */
export interface IssuedCardSecret {
  pan: string
  cvv: string
  expMonth: string
  expYear: string
}

export interface IssuedCardResult {
  ok: boolean
  unsupported?: boolean
  unconfirmed?: boolean
  providerRef?: string
  cardLast4?: string
  cardState?: 'open' | 'closed' | 'paused'
  cardLimitMinor?: number
  /** For private checkout injection only. Never include this object in a public result. */
  secret?: IssuedCardSecret
  message: string
}

export interface PrivacyCardSummary {
  token: string
  memo: string
  lastFour: string
  state: 'open' | 'closed' | 'paused'
  spendLimitMinor: number
  singleUseLifetime?: boolean
  secret?: IssuedCardSecret
}

export interface PrivacyTransactionSummary {
  token: string
  cardToken: string
  amountMinor: number
  authorizationAmountMinor: number
  status: string
  result: string
  merchantName: string
  createdAt: string
}

export interface MerchantSubmitResult {
  status: 'confirmed' | 'unconfirmed' | 'price_changed' | 'declined' | 'needs_input'
  orderNumber?: string
  receiptRef?: string
  newTotalMinor?: number
  screenshotPath?: string
  message: string
}

const DEFAULT_PRIVACY_API_BASE = 'https://api.privacy.com/v1'

function tailOfKey(key: string): string | undefined {
  const trimmed = key.trim()
  return trimmed.length >= 8 ? trimmed.slice(-4) : undefined
}

function normalizeCardState(state: string | undefined): 'open' | 'closed' | 'paused' {
  const up = (state ?? '').toUpperCase()
  if (up === 'CLOSED') return 'closed'
  return up === 'OPEN' ? 'open' : 'paused'
}

export interface PrivacyApiClient {
  listFundingSources(
    apiKey: string,
  ): Promise<{ ok: true; sources: PrivacyFundingSource[] } | { ok: false; refused?: boolean; message: string }>
  createSingleUseCard(
    apiKey: string,
    input: {
      amountMinor: number
      currency: string
      memo: string
      fundingToken?: string
      /** If true, rounds fractional cents up to the next whole dollar (Privacy API requires whole-dollar limits). */
      allowWholeDollarCeiling?: boolean
    },
  ): Promise<IssuedCardResult>
  getCard(
    apiKey: string,
    cardToken: string,
  ): Promise<{ ok: true; card: PrivacyCardSummary } | { ok: false; message: string }>
  findCardByMemo(
    apiKey: string,
    memoSubstring: string,
  ): Promise<{ ok: true; card: PrivacyCardSummary | null } | { ok: false; message: string }>
  closeCard(apiKey: string, cardToken: string): Promise<{ ok: boolean; message: string }>
  listTransactions(
    apiKey: string,
    input?: { cardToken?: string; pageSize?: number },
  ): Promise<{ ok: true; transactions: PrivacyTransactionSummary[] } | { ok: false; message: string }>
}

/**
 * Real Privacy.com REST API v1 client (`https://api.privacy.com/v1`).
 *
 * Uses official plural v1 endpoints:
 * - GET   /v1/funding_sources
 * - POST  /v1/cards
 * - GET   /v1/cards & GET /v1/cards/{card_token}
 * - PATCH /v1/cards/{card_token}
 * - GET   /v1/transactions
 */
export function createPrivacyApiClient(
  fetcher: (input: string | URL | Request, init?: RequestInit) => Promise<Response> = fetch,
  apiBase = DEFAULT_PRIVACY_API_BASE,
): PrivacyApiClient {
  const base = apiBase.replace(/\/+$/, '')

  return {
    async listFundingSources(apiKey) {
      try {
        const res = await fetcher(`${base}/funding_sources`, {
          method: 'GET',
          headers: { Authorization: `api-key ${apiKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        })
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            refused: true,
            message: 'Privacy refused this API key. Check that API access is enabled on your Privacy plan.',
          }
        }
        if (!res.ok) {
          return { ok: false, message: `Privacy returned HTTP ${res.status}.` }
        }
        const body = (await res.json()) as
          | {
              data?: Array<{
                token?: string
                type?: string
                nickname?: string | null
                account_name?: string | null
                last_four?: string | null
                state?: string
              }>
            }
          | Array<{
              token?: string
              type?: string
              nickname?: string | null
              account_name?: string | null
              last_four?: string | null
              state?: string
            }>
        const rows = Array.isArray(body) ? body : (body.data ?? [])
        const sources: PrivacyFundingSource[] = rows
          .filter((item) => Boolean(item.token))
          .map((item) => ({
            token: String(item.token),
            type: String(item.type ?? 'DEPOSITORY_CHECKING'),
            accountName: String(item.nickname?.trim() || item.account_name?.trim() || 'Checking account'),
            lastFour: String(item.last_four ?? '0000'),
            state: String(item.state ?? 'ENABLED'),
          }))
        return { ok: true, sources }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Could not reach Privacy.' }
      }
    },

    async createSingleUseCard(apiKey, { amountMinor, currency, memo, fundingToken, allowWholeDollarCeiling = false }) {
      if (currency.toUpperCase() !== 'USD') {
        return {
          ok: false,
          unsupported: true,
          message: `Privacy supports USD cards only; cannot issue a ${currency} card.`,
        }
      }
      if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
        return { ok: false, unsupported: true, message: 'Purchase amount must be a positive integer in cents.' }
      }
      // Privacy's spend_limit is in cents and must be a whole-dollar multiple of 100.
      let cardLimitMinor = amountMinor
      if (amountMinor % 100 !== 0) {
        if (!allowWholeDollarCeiling) {
          return {
            ok: false,
            unsupported: true,
            message:
              'Privacy enforces whole-dollar card limits and cannot cap this fractional cent total exactly. Enable whole-dollar ceiling on the profile or finish at store.',
          }
        }
        cardLimitMinor = Math.ceil(amountMinor / 100) * 100
      }

      try {
        const res = await fetcher(`${base}/cards`, {
          method: 'POST',
          headers: {
            Authorization: `api-key ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            type: 'SINGLE_USE',
            memo: memo.slice(0, 80),
            spend_limit: cardLimitMinor,
            spend_limit_duration: 'FOREVER',
            state: 'OPEN',
            ...(fundingToken ? { funding_token: fundingToken } : {}),
          }),
          signal: AbortSignal.timeout(20_000),
        })
        if (!res.ok) {
          return {
            ok: false,
            unconfirmed: res.status >= 500 || res.status === 408,
            message:
              res.status === 401 || res.status === 403
                ? 'Privacy declined card issuance. Reconnect Privacy in Money → Profiles or Settings → Connections.'
                : `Privacy declined card issuance (HTTP ${res.status}).`,
          }
        }
        const data = (await res.json()) as {
          token?: string
          last_four?: string
          state?: string
          pan?: string
          cvv?: string
          exp_month?: string
          exp_year?: string
        }
        if (!data.token)
          return {
            ok: false,
            unconfirmed: true,
            message: 'Privacy did not confirm the card reference. Check issuance before retrying.',
          }
        const secret: IssuedCardSecret | undefined =
          data.pan && data.cvv && data.exp_month && data.exp_year
            ? {
                pan: String(data.pan),
                cvv: String(data.cvv),
                expMonth: String(data.exp_month).padStart(2, '0'),
                expYear: String(data.exp_year),
              }
            : undefined
        const last4 = data.last_four ?? (secret ? secret.pan.slice(-4) : '0000')
        const ceilingNote =
          cardLimitMinor !== amountMinor
            ? ` (capped at $${(cardLimitMinor / 100).toFixed(0)} whole-dollar ceiling)`
            : ''
        return {
          ok: true,
          providerRef: data.token,
          cardLast4: last4,
          cardState: normalizeCardState(data.state),
          cardLimitMinor,
          secret,
          message: `Issued Privacy single-use card •••• ${last4}${ceilingNote}.`,
        }
      } catch {
        // Response lost — keep issuance unconfirmed so Sky checks Privacy by memo before ever issuing another card.
        return {
          ok: false,
          unconfirmed: true,
          message: 'Card request response was lost. Check Privacy before retrying — no second card will be issued.',
        }
      }
    },

    async getCard(apiKey, cardToken) {
      try {
        const res = await fetcher(`${base}/cards/${encodeURIComponent(cardToken)}`, {
          method: 'GET',
          headers: { Authorization: `api-key ${apiKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        })
        if (!res.ok) return { ok: false, message: `Privacy card lookup failed (HTTP ${res.status}).` }
        const data = (await res.json()) as {
          token?: string
          memo?: string
          last_four?: string
          state?: string
          type?: string
          spend_limit_duration?: string
          spend_limit?: number
          pan?: string
          cvv?: string
          exp_month?: string
          exp_year?: string
        }
        const secret: IssuedCardSecret | undefined =
          data.pan && data.cvv && data.exp_month && data.exp_year
            ? {
                pan: String(data.pan),
                cvv: String(data.cvv),
                expMonth: String(data.exp_month).padStart(2, '0'),
                expYear: String(data.exp_year),
              }
            : undefined
        return {
          ok: true,
          card: {
            token: String(data.token ?? cardToken),
            memo: String(data.memo ?? ''),
            lastFour: String(data.last_four ?? (secret ? secret.pan.slice(-4) : '0000')),
            state: normalizeCardState(data.state),
            singleUseLifetime: data.type === 'SINGLE_USE' && data.spend_limit_duration === 'FOREVER',
            spendLimitMinor: typeof data.spend_limit === 'number' ? data.spend_limit : 0,
            secret,
          },
        }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Could not reach Privacy.' }
      }
    },

    async findCardByMemo(apiKey, memoSubstring) {
      try {
        const res = await fetcher(`${base}/cards?page=1&page_size=50`, {
          method: 'GET',
          headers: { Authorization: `api-key ${apiKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        })
        if (!res.ok) return { ok: false, message: `Privacy card list failed (HTTP ${res.status}).` }
        const body = (await res.json()) as {
          data?: Array<{
            token?: string
            memo?: string
            last_four?: string
            state?: string
            spend_limit?: number
          }>
        }
        const match = (body.data ?? []).find((c) => typeof c.memo === 'string' && c.memo.includes(memoSubstring))
        if (!match?.token) return { ok: true, card: null }
        return {
          ok: true,
          card: {
            token: String(match.token),
            memo: String(match.memo ?? ''),
            lastFour: String(match.last_four ?? '0000'),
            state: normalizeCardState(match.state),
            spendLimitMinor: typeof match.spend_limit === 'number' ? match.spend_limit : 0,
          },
        }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Could not reach Privacy.' }
      }
    },

    async closeCard(apiKey, cardToken) {
      try {
        const res = await fetcher(`${base}/cards/${encodeURIComponent(cardToken)}`, {
          method: 'PATCH',
          headers: {
            Authorization: `api-key ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ state: 'CLOSED' }),
          signal: AbortSignal.timeout(15_000),
        })
        return res.ok
          ? { ok: true, message: 'Unused Privacy card closed.' }
          : { ok: false, message: `Could not close Privacy card (HTTP ${res.status}).` }
      } catch {
        return { ok: false, message: 'Could not reach Privacy to close the card.' }
      }
    },

    async listTransactions(apiKey, input) {
      try {
        const params = new URLSearchParams()
        if (input?.cardToken) params.set('card_token', input.cardToken)
        params.set('page_size', String(input?.pageSize ?? 50))
        const res = await fetcher(`${base}/transactions?${params.toString()}`, {
          method: 'GET',
          headers: { Authorization: `api-key ${apiKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        })
        if (!res.ok) return { ok: false, message: `Privacy transactions lookup failed (HTTP ${res.status}).` }
        const body = (await res.json()) as {
          data?: Array<{
            token?: string
            card_token?: string
            amount?: number
            authorization_amount?: number
            status?: string
            result?: string
            merchant?: { descriptor?: string; name?: string }
            created?: string
          }>
        }
        const transactions: PrivacyTransactionSummary[] = (body.data ?? [])
          .filter((t) => Boolean(t.token))
          .map((t) => ({
            token: String(t.token),
            cardToken: String(t.card_token ?? input?.cardToken ?? ''),
            amountMinor: typeof t.amount === 'number' ? t.amount : 0,
            authorizationAmountMinor: typeof t.authorization_amount === 'number' ? t.authorization_amount : 0,
            status: String(t.status ?? 'PENDING'),
            result: String(t.result ?? 'APPROVED'),
            merchantName: String(t.merchant?.descriptor || t.merchant?.name || 'Merchant'),
            createdAt: String(t.created ?? instantNow()),
          }))
        return { ok: true, transactions }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Could not reach Privacy.' }
      }
    },
  }
}

export interface PrivacyConnectionHost {
  hasKey(): Promise<boolean>
  status(): Promise<PrivacyStatus>
  saveKey(apiKey: string): Promise<{ ok: true; sources: PrivacyFundingSource[] } | { ok: false; message: string }>
  removeKey(): Promise<void>
  readKey(): Promise<string | null>
  client: PrivacyApiClient
}

/** Keychain-backed Privacy.com connection host for Money → Profiles and Settings → Connections → Privacy. */
export function createPrivacyConnectionHost(
  secrets: SecretsProvider,
  client: PrivacyApiClient = createPrivacyApiClient(),
): PrivacyConnectionHost {
  const hasKey = async (): Promise<boolean> => {
    const entries = await secrets.list(PRIVACY_SECRET.category).catch(() => [])
    return entries.some((e) => e.name === PRIVACY_SECRET.name)
  }
  const readKey = async (): Promise<string | null> => {
    if (!(await hasKey())) return null
    const entry = await secrets.get(PRIVACY_SECRET.category, PRIVACY_SECRET.name).catch(() => null)
    return entry?.type === 'secret' ? entry.val : null
  }
  return {
    client,
    hasKey,
    readKey,
    async status() {
      const key = await readKey()
      if (!key) return { connected: false, fundingSources: [] }
      const checked = await client.listFundingSources(key)
      const checkedAt = instantNow()
      if (!checked.ok) {
        return {
          connected: false,
          tail: tailOfKey(key),
          ...(checked.refused ? { refused: true } : {}),
          error: checked.message,
          fundingSources: [],
          checkedAt,
        }
      }
      return {
        connected: true,
        tail: tailOfKey(key),
        fundingSources: checked.sources,
        checkedAt,
      }
    },
    async saveKey(apiKey) {
      const trimmed = apiKey.trim()
      if (!trimmed) return { ok: false, message: 'Paste your Privacy API key first.' }
      const checked = await client.listFundingSources(trimmed)
      if (!checked.ok) return { ok: false, message: checked.message }
      const existing = await secrets.get(PRIVACY_SECRET.category, PRIVACY_SECRET.name).catch(() => null)
      await secrets.set(
        PRIVACY_SECRET.category,
        PRIVACY_SECRET.name,
        existing?.type === 'secret' ? updateEntry(existing, { val: trimmed }) : createSecret(trimmed),
      )
      return { ok: true, sources: checked.sources }
    },
    async removeKey() {
      const entries = await secrets.list(PRIVACY_SECRET.category).catch(() => [])
      if (entries.some((e) => e.name === PRIVACY_SECRET.name)) {
        await secrets.delete(PRIVACY_SECRET.category, PRIVACY_SECRET.name)
      }
    },
  }
}

/** Clearly labeled simulated issuer & test merchant for zero-funds checkout & recovery testing. */
export function simulateCardIssuance(wallet: WalletRecord, order: PurchaseOrder): IssuedCardResult {
  const suffix = String((Math.abs(hashString(order.id)) % 9000) + 1000)
  return {
    ok: true,
    providerRef: `sim_card_${order.id.slice(-8)}_${suffix}`,
    cardLast4: suffix,
    cardState: 'open',
    cardLimitMinor: order.pricing.totalMinor,
    secret: {
      pan: `424242424242${suffix}`,
      cvv: '123',
      expMonth: '12',
      expYear: '2029',
    },
    message: `Simulated exact-cent single-use card •••• ${suffix} issued via ${wallet.label}.`,
  }
}

export function simulateMerchantSubmission(order: PurchaseOrder): MerchantSubmitResult {
  const mode = order.simulationMode ?? 'normal'
  if (mode === 'price_change') {
    const bumped = order.pricing.totalMinor + 800
    return {
      status: 'price_changed',
      newTotalMinor: bumped,
      message: 'Store shipping increased by $8.00 before submission. Old approval invalidated; no order submitted.',
    }
  }
  if (mode === 'lost_response') {
    return {
      status: 'unconfirmed',
      message:
        'The store response was lost after submission started. The order may have gone through — run Check status before trying again.',
    }
  }
  if (mode === 'card_only_no_order') {
    return {
      status: 'unconfirmed',
      message:
        'Payment authorized, but no store order confirmation was received. Reservation kept open for investigation.',
    }
  }
  if (mode === 'declined') {
    return {
      status: 'declined',
      message: 'Simulated merchant declined the order. Unused card closed and budget released.',
    }
  }
  const num = `SIM-${String((Math.abs(hashString(order.id)) % 900000) + 100000)}`
  return {
    status: 'confirmed',
    orderNumber: num,
    receiptRef: `receipt-${num.toLowerCase()}`,
    message: `Simulated store confirmed order ${num}.`,
  }
}

export function simulateMerchantLookup(order: PurchaseOrder): {
  found: boolean
  orderNumber?: string
  receiptRef?: string
  message: string
} {
  if (order.simulationMode === 'card_only_no_order') {
    return {
      found: false,
      message: 'Store lookup still shows no order for this authorization. Contact the store or wait for reversal.',
    }
  }
  const num = order.merchant.orderNumber ?? `SIM-${String((Math.abs(hashString(order.id)) % 900000) + 100000)}`
  return {
    found: true,
    orderNumber: num,
    receiptRef: order.merchant.receiptRef ?? `receipt-${num.toLowerCase()}`,
    message: `Store confirmed single submission ${num} and supplied verified receipt.`,
  }
}

function hashString(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h
}
