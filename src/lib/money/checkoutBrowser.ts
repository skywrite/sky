import { mkdir } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { chromium, type BrowserContext, type Frame, type Locator, type Page } from 'playwright'
import { DIR_SKY_LOCAL } from '#config'
import { browserBinary } from '#lib/browser/mcp/browserDriver.ts'
import { acquireBrowserProfile, prepareBrowserProfile } from '#lib/browser/signIn/profile.ts'
import { ensureVirtualDisplay, resolveBrowserHeadless } from '#lib/browser/xvfb.ts'
import { fillCheckoutEmail } from './checkoutFields.ts'
import type { IssuedCardSecret, MerchantSubmitResult } from './providers.ts'
import type { BillingProfile, PrivateDeliveryAddress, PurchaseOrder } from './types.ts'
import {
  CheckoutGuardError,
  matchesAllowedCheckoutHost,
  normalizeAllowedDomain,
  resolvePublicCheckoutHost,
  validatePublicHttpsUrl,
  type HostResolver,
} from './urlGuard.ts'

export interface CheckoutBrowserInput {
  order: PurchaseOrder
  card: IssuedCardSecret
  address?: PrivateDeliveryAddress
  billing?: BillingProfile
  /** Optional approved merchant domains enforced on initial URL, every redirect, and final page origin. */
  allowedDomains?: string[]
  /** Persistent profile directory; defaults to ~/.sky/browser/checkout-profile (preserves store sign-ins). */
  profileDir?: string
  /** Owner-only directory where redacted checkout confirmation / handoff screenshots are saved. */
  screenshotsDir?: string
  /** Optional headless override (on Linux with Xvfb, virtual framebuffer runs headed automatically). */
  headless?: boolean
  /** Permit http://127.0.0.1 / localhost strictly in isolated automated tests. */
  allowLoopbackForTest?: boolean
  /** Optional DNS lookup override for isolated tests verifying public-IP pinning. */
  resolveHost?: HostResolver
  signal?: AbortSignal
}

export type CheckoutExecutor = (input: CheckoutBrowserInput) => Promise<MerchantSubmitResult>

export const SKY_CHECKOUT_BROWSER_PROFILE = path.join(DIR_SKY_LOCAL, 'browser', 'checkout-profile')

/** Redact PAN (raw, spaced, dashed) and CVV so card secrets can never appear in logs, errors, or receipts. */
export function redactCardSecrets(text: string, card: IssuedCardSecret): string {
  const digits = card.pan.replace(/\D/g, '')
  const last4 = digits.slice(-4)
  const variants = new Set<string>([card.pan, digits])
  if (digits.length >= 12) {
    variants.add(digits.replace(/(.{4})/g, '$1 ').trim())
    variants.add(digits.replace(/(.{4})/g, '$1-').trim())
  }
  let clean = text
  for (const v of variants) {
    if (v.length >= 8) clean = clean.replaceAll(v, `•••• •••• •••• ${last4}`)
  }
  if (card.cvv.length >= 3) {
    clean = clean.replace(new RegExp(`\\b${escapeRegex(card.cvv)}\\b`, 'g'), '•••')
  }
  return clean
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function containsCardPan(text: string, card: IssuedCardSecret): boolean {
  const digits = card.pan.replace(/\D/g, '')
  if (digits.length < 12) return false
  if (text.includes(digits) || text.includes(card.pan)) return true
  return text.replace(/[\s-]/g, '').includes(digits)
}

/**
 * Scrub unexpected browser launch or runtime errors into a safe, concise user-facing message.
 * Never leaks OS paths, browser binary locations, usernames, CLI flags, stack traces, or card secrets.
 */
export function safeCheckoutErrorMessage(err: unknown, card?: IssuedCardSecret, submissionStarted = false): string {
  if (err instanceof CheckoutGuardError) {
    const clean = card ? redactCardSecrets(err.safeMessage, card) : err.safeMessage
    if (!/[\\/\n\r]|--[a-z]/i.test(clean)) return clean
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return 'Virtual browser checkout was cancelled before payment. Finish checkout directly at the store if needed.'
  }
  if (submissionStarted) {
    return 'Virtual browser checkout was interrupted after submission started. Check store orders and Privacy transactions before retrying.'
  }
  return 'Virtual browser checkout could not start or load the store page. Finish checkout directly at the store.'
}

/**
 * Validate a checkout URL against Sky's public HTTPS SSRF rules.
 * Loopback HTTP (`127.0.0.1` / `localhost`) is permitted strictly when `allowLoopback` is true in automated tests.
 */
export function validateCheckoutUrl(rawUrl: string | undefined, allowLoopback: boolean): URL | null {
  if (!rawUrl) return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 8192 || /[\u0000-\u0020\u007f\\]/.test(trimmed)) return null
  const publicHttps = validatePublicHttpsUrl(trimmed)
  if (publicHttps) return publicHttps
  if (!allowLoopback) return null
  try {
    const parsed = new URL(trimmed)
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      !parsed.username &&
      !parsed.password &&
      !trimmed.match(/^[a-z]+:\/\/([^/?#]*)/i)?.[1].includes('@')
    ) {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  return host === '127.0.0.1' || host === 'localhost'
}

/**
 * Build pinned public IPv4 `--host-resolver-rules` for Chromium so checkout cannot resolve
 * private/local addresses or rebind DNS after validation.
 */
export async function resolveCheckoutHostRules(
  url: URL,
  allowedDomains: readonly string[],
  allowLoopback: boolean,
  resolveHost?: HostResolver,
): Promise<{ resolverRule: string; verifiedHosts: Map<string, boolean> }> {
  const verifiedHosts = new Map<string, boolean>()
  const primaryHost = url.hostname.toLowerCase().replace(/\.$/, '')

  if (allowLoopback && isLoopbackHost(primaryHost)) {
    verifiedHosts.set('127.0.0.1', true)
    verifiedHosts.set('localhost', true)
    return {
      resolverRule: '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      verifiedHosts,
    }
  }

  const primaryIp = await resolvePublicCheckoutHost(primaryHost, resolveHost)
  verifiedHosts.set(primaryHost, true)
  const rules: string[] = [`MAP ${primaryHost} ${primaryIp}`]

  for (const entry of allowedDomains) {
    const domain = normalizeAllowedDomain(entry)
    if (!domain || verifiedHosts.has(domain)) continue
    try {
      const ip = await resolvePublicCheckoutHost(domain, resolveHost)
      verifiedHosts.set(domain, true)
      rules.push(`MAP ${domain} ${ip}`)
    } catch {
      // Extra allowed domains that do not directly resolve (e.g. parent apex) stay unpinned;
      // MAP * ~NOTFOUND and CDP DNS checks still prevent any private resolution.
    }
  }

  return {
    resolverRule: `--host-resolver-rules=${[...rules, 'MAP * ~NOTFOUND'].join(', ')}`,
    verifiedHosts,
  }
}

async function detectCaptchaOrChallenge(page: Page): Promise<string | null> {
  for (const frame of page.frames()) {
    const url = frame.url().toLowerCase()
    if (
      url.includes('recaptcha') ||
      url.includes('hcaptcha') ||
      url.includes('challenges.cloudflare.com') ||
      url.includes('turnstile') ||
      url.includes('3dsecure') ||
      url.includes('acs.cardinalcommerce')
    ) {
      return 'The store presented a verification or CAPTCHA challenge.'
    }
    const found = await frame
      .evaluate(() => {
        if (
          document.querySelector(
            '.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey], input[name="cf-turnstile-response"], input[name="g-recaptcha-response"], [data-captcha="true"]',
          )
        ) {
          return 'captcha'
        }
        const text = (document.body?.innerText ?? '').toLowerCase()
        if (
          text.includes('verify you are human') ||
          text.includes('complete the captcha') ||
          text.includes('are you a robot') ||
          text.includes('3-d secure verification')
        ) {
          return 'challenge'
        }
        return null
      })
      .catch(() => null)
    if (found) return 'The store presented a human verification or CAPTCHA challenge.'
  }
  return null
}

const totalSelectors = [
  '[data-checkout-total]',
  '[data-testid="order-total"]',
  '[data-testid="checkout-total"]',
  '#order-total',
  '.order-total',
  '.checkout-total',
]

/** The guest can point to a merchant-specific total. Only a single visible USD amount can release a card. */
export async function visibleCheckoutTotal(page: Page, selector = totalSelectors.join(',')): Promise<number | null> {
  const labels = await page
    .locator(selector)
    .filter({ visible: true })
    .allInnerTexts()
    .catch(() => [])
  if (labels.length !== 1) return null
  const label = labels[0]!.trim()
  const match =
    /^(?:(?:order total|grand total|total(?: due)?|amount due)\s*:?\s*)?(?:US\$|USD\s*\$?|\$)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(?:USD)?$/i.exec(
      label,
    )
  if (!match) return null
  const cents = Number(match[1]!.replaceAll(',', '')) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null
}

/** Read an explicit checkout total displayed on the page (in integer cents) if unambiguously present. */
async function readDisplayedTotalMinor(page: Page): Promise<number | null> {
  const raw = await page
    .evaluate((selectors) => {
      for (const sel of selectors) {
        const el = document.querySelector(sel)
        if (!el) continue
        const attr = el.getAttribute('data-checkout-total')
        if (attr && /^\d+$/.test(attr.trim())) return { cents: Number(attr.trim()) }
        const text = (el.textContent ?? '').trim()
        if (text) return { text }
      }
      return null
    }, totalSelectors)
    .catch(() => null)

  if (!raw) return null
  if ('cents' in raw && typeof raw.cents === 'number' && Number.isFinite(raw.cents) && raw.cents > 0) {
    return raw.cents
  }
  if ('text' in raw && typeof raw.text === 'string') {
    const m = raw.text.match(/\$\s*([0-9][0-9,]*(?:\.\d{1,2})?)/)
    if (m) {
      const cleaned = m[1].replaceAll(',', '')
      const [whole, frac = ''] = cleaned.split('.')
      const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0').slice(0, 2))
      return Number.isFinite(cents) && cents > 0 ? cents : null
    }
  }
  return null
}

async function fillFirstVisible(frames: Frame[], selectors: string[], value: string): Promise<boolean> {
  if (!value) return false
  for (const frame of frames) {
    for (const selector of selectors) {
      try {
        const loc: Locator = frame.locator(selector).first()
        if ((await loc.count()) > 0 && (await loc.isVisible())) {
          await loc.fill(value, { timeout: 3000 })
          return true
        }
      } catch {
        // Try next selector or frame
      }
    }
  }
  return false
}

async function selectOrFillExpiry(frames: Frame[], expMonth: string, expYear: string): Promise<boolean> {
  const shortYear = expYear.slice(-2)
  const combined = `${expMonth}/${shortYear}`
  const filledCombined = await fillFirstVisible(
    frames,
    [
      'input[autocomplete="cc-exp"]',
      'input[data-elements-stable-field-name="cardExpiry"]',
      'input[name*="expir" i]:not([name*="month" i]):not([name*="year" i])',
      'input[id*="expir" i]:not([id*="month" i]):not([id*="year" i])',
      'input[placeholder*="MM/YY" i]',
      'input[placeholder*="MM / YY" i]',
    ],
    combined,
  )
  if (filledCombined) return true

  let monthOk = false
  let yearOk = false
  for (const frame of frames) {
    for (const sel of [
      'select[autocomplete="cc-exp-month"]',
      'select[name*="month" i]',
      'input[autocomplete="cc-exp-month"]',
      'input[name*="exp_month" i]',
    ]) {
      try {
        const loc = frame.locator(sel).first()
        if ((await loc.count()) > 0 && (await loc.isVisible())) {
          const tag = await loc.evaluate((el) => el.tagName.toLowerCase())
          if (tag === 'select') {
            await loc
              .selectOption([{ value: expMonth }, { value: String(Number(expMonth)) }])
              .catch(() => loc.selectOption(expMonth))
          } else {
            await loc.fill(expMonth)
          }
          monthOk = true
          break
        }
      } catch {
        // continue
      }
    }
    for (const sel of [
      'select[autocomplete="cc-exp-year"]',
      'select[name*="year" i]',
      'input[autocomplete="cc-exp-year"]',
      'input[name*="exp_year" i]',
    ]) {
      try {
        const loc = frame.locator(sel).first()
        if ((await loc.count()) > 0 && (await loc.isVisible())) {
          const tag = await loc.evaluate((el) => el.tagName.toLowerCase())
          if (tag === 'select') {
            await loc.selectOption([{ value: expYear }, { value: shortYear }]).catch(() => loc.selectOption(expYear))
          } else {
            await loc.fill(expYear)
          }
          yearOk = true
          break
        }
      } catch {
        // continue
      }
    }
  }
  return monthOk && yearOk
}

function verifiedCheckoutFrames(page: Page, allowedDomains: readonly string[], allowLoopback: boolean): Frame[] {
  const main = page.mainFrame()
  let mainOrigin: string | null = null
  try {
    mainOrigin = new URL(page.url()).origin
  } catch {
    mainOrigin = null
  }
  return page.frames().filter((frame) => {
    if (frame === main) return true
    const frameUrl = frame.url()
    if (!frameUrl || frameUrl === 'about:blank') return true
    const parsed = validateCheckoutUrl(frameUrl, allowLoopback)
    if (!parsed) return false
    if (mainOrigin && parsed.origin === mainOrigin) return true
    if (allowedDomains.length > 0) return matchesAllowedCheckoutHost(parsed.hostname, allowedDomains, allowLoopback)
    return true
  })
}

async function fillShippingAndBilling(
  page: Page,
  address: PrivateDeliveryAddress | undefined,
  billing: BillingProfile | undefined,
  allowedDomains: readonly string[],
  allowLoopback: boolean,
) {
  const frames = verifiedCheckoutFrames(page, allowedDomains, allowLoopback)
  if (address && !(await fillCheckoutEmail(page, page.url(), address.email))) return false
  if (billing?.billingEmail) {
    const billingSelectors = ['input[autocomplete="billing email"]', 'input[name="billing_email" i]']
    if (!address) billingSelectors.push('input[autocomplete="email"]', 'input[type="email"]', 'input[name*="email" i]')
    await fillFirstVisible(frames, billingSelectors, billing.billingEmail)
  }
  if (address) {
    await fillFirstVisible(
      frames,
      [
        'input[autocomplete="shipping name"]',
        'input[autocomplete="name"]',
        'input[name="shipping_name" i]',
        'input[name="full_name" i]',
      ],
      address.recipientLine || address.personName,
    )
    await fillFirstVisible(
      frames,
      [
        'input[autocomplete="shipping address-line1"]',
        'input[autocomplete="address-line1"]',
        'input[name*="address1" i]',
        'input[name*="street" i]',
      ],
      address.line1,
    )
    if (address.line2) {
      await fillFirstVisible(
        frames,
        [
          'input[autocomplete="shipping address-line2"]',
          'input[autocomplete="address-line2"]',
          'input[name*="address2" i]',
        ],
        address.line2,
      )
    }
    await fillFirstVisible(
      frames,
      [
        'input[autocomplete="shipping address-level2"]',
        'input[autocomplete="address-level2"]',
        'input[name*="city" i]',
      ],
      address.locality,
    )
    if (address.region) {
      await fillFirstVisible(
        frames,
        [
          'input[autocomplete="shipping address-level1"]',
          'input[autocomplete="address-level1"]',
          'input[name*="state" i]',
          'input[name*="region" i]',
        ],
        address.region,
      )
    }
    await fillFirstVisible(
      frames,
      [
        'input[autocomplete="shipping postal-code"]',
        'input[autocomplete="postal-code"]',
        'input[name*="zip" i]',
        'input[name*="postal" i]',
      ],
      address.postalCode,
    )
    if (address.phone) {
      await fillFirstVisible(
        frames,
        ['input[autocomplete="tel"]', 'input[type="tel"]', 'input[name*="phone" i]'],
        address.phone,
      )
    }
  }
  return true
}

export async function fillCardFields(
  page: Page,
  card: IssuedCardSecret,
  cardholderName: string,
  postalCode: string | undefined,
  allowedDomains: readonly string[],
  allowLoopback: boolean,
  fieldOrigin?: string,
): Promise<{ panFilled: boolean; expFilled: boolean; cvvFilled: boolean }> {
  const frames = verifiedCheckoutFrames(page, allowedDomains, allowLoopback).filter(
    (frame) => !fieldOrigin || validateCheckoutUrl(frame.url(), false)?.origin === fieldOrigin,
  )
  const panFilled = await fillFirstVisible(
    frames,
    [
      'input[autocomplete="cc-number"]',
      'input[data-elements-stable-field-name="cardNumber"]',
      'input[name*="card_number" i]',
      'input[name*="cardnumber" i]',
      'input[name*="card-number" i]',
      'input[name*="ccnumber" i]',
      'input[id*="card-number" i]',
      'input[id*="card_number" i]',
      'input[placeholder*="card number" i]',
      'input[placeholder*="1234" i]',
    ],
    card.pan,
  )
  const expFilled = await selectOrFillExpiry(frames, card.expMonth, card.expYear)
  const cvvFilled = await fillFirstVisible(
    frames,
    [
      'input[autocomplete="cc-csc"]',
      'input[data-elements-stable-field-name="cardCvc"]',
      'input[name*="cvv" i]',
      'input[name*="cvc" i]',
      'input[name*="security_code" i]',
      'input[name*="security-code" i]',
      'input[id*="cvv" i]',
      'input[id*="cvc" i]',
      'input[placeholder*="cvc" i]',
      'input[placeholder*="cvv" i]',
    ],
    card.cvv,
  )
  if (cardholderName) {
    await fillFirstVisible(
      frames,
      ['input[autocomplete="cc-name"]', 'input[name*="cardholder" i]', 'input[name*="name_on_card" i]'],
      cardholderName,
    )
  }
  if (postalCode) {
    await fillFirstVisible(
      frames,
      ['input[autocomplete="billing postal-code"]', 'input[name*="billing_zip" i]', 'input[name*="billing_postal" i]'],
      postalCode,
    )
  }
  return { panFilled, expFilled, cvvFilled }
}

async function clickCheckoutStepButtonIfNeeded(page: Page): Promise<boolean> {
  const candidates = page.locator('button, input[type="submit"], a[role="button"]')
  const count = await candidates.count().catch(() => 0)
  for (let i = 0; i < Math.min(count, 40); i++) {
    const btn = candidates.nth(i)
    if (!(await btn.isVisible().catch(() => false))) continue
    const label = (
      (await btn.innerText().catch(() => '')) ||
      (await btn.getAttribute('value').catch(() => '')) ||
      ''
    ).trim()
    if (/^(add to cart|proceed to checkout|continue to payment|checkout|go to checkout)$/i.test(label)) {
      await btn.click({ timeout: 5000 }).catch(() => {})
      await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => {})
      return true
    }
  }
  return false
}

async function findSubmitButton(page: Page): Promise<Locator | null> {
  const patterns = [
    /^(place order|complete order|complete purchase|pay now|submit order|buy now|confirm order|pay\s+\$[\d.,]+)$/i,
    /(place order|complete purchase|pay now|submit order)/i,
  ]
  for (const frame of page.frames()) {
    const buttons = frame.locator('button[type="submit"], input[type="submit"], button:not([type="button"])')
    const count = await buttons.count().catch(() => 0)
    for (const pattern of patterns) {
      for (let i = 0; i < Math.min(count, 30); i++) {
        const btn = buttons.nth(i)
        if (!(await btn.isVisible().catch(() => false))) continue
        const text = (
          (await btn.innerText().catch(() => '')) ||
          (await btn.getAttribute('value').catch(() => '')) ||
          (await btn.getAttribute('aria-label').catch(() => '')) ||
          ''
        ).trim()
        if (pattern.test(text)) return btn
      }
    }
  }
  return null
}

const PAYMENT_DECLINE_REGEX =
  /\b(?:card|payment|transaction|charge|authorization)\s+(?:was\s+)?(?:declined|rejected|refused|failed|unsuccessful)\b/i

const PAYMENT_DECLINE_PHRASES = [
  'declined by your bank',
  'unable to process your payment',
  'could not process your payment',
  'payment could not be processed',
  'error processing your payment',
  'payment error',
  'insufficient funds',
  'do not honor',
  'invalid card',
  'expired card',
  'card expired',
  'invalid cvv',
  'invalid cvc',
  'invalid security code',
  'security code is invalid',
  'please try another payment method',
  'please check your card details',
] as const

const CHECKOUT_ERROR_PHRASES = [
  'order failed',
  'order could not be placed',
  'order was not placed',
  'could not be placed',
  'was not placed',
  'order could not be confirmed',
  'could not be confirmed',
  'was not confirmed',
  'unable to confirm',
  'order not confirmed',
  'not confirmed',
  'unable to place your order',
  'checkout failed',
  'something went wrong',
  'an error occurred',
  'could not be completed',
  'was not completed',
] as const

const CLEAR_CONFIRMATION_PHRASES = [
  'thank you for your order',
  'thanks for your order',
  'your order is confirmed',
  'your order has been confirmed',
  'order confirmed',
  'your order has been placed',
  'your order is placed',
  'order placed',
  'your order is complete',
  'purchase confirmed',
  'purchase complete',
  'we have received your order',
  "we've received your order",
  'we’ve received your order',
] as const

function normalizeOrderNumber(raw: string | null | undefined): string | null {
  if (!raw) return null
  const candidate = raw.trim().replace(/^#/, '')
  if (!candidate || candidate.includes('•')) return null
  if (!/^[A-Z0-9][A-Z0-9_-]{2,31}$/i.test(candidate)) return null
  if (!/\d/.test(candidate)) return null
  return candidate
}

/**
 * Pure post-submit page confirmation parser.
 * - Decline/error phrasing always takes precedence and is never overridden.
 * - Generic words like "receipt" never confirm an order.
 * - Requires a real order/confirmation reference containing digits alongside clear confirmation context
 *   (never fabricates synthetic WEB-XXXXXX order numbers).
 */
export function parseCheckoutConfirmation(input: {
  bodyText: string
  explicitOrderAttr?: string | null
  explicitOrderText?: string | null
  hasCardInputVisible?: boolean
}): {
  declined?: string
  confirmed?: { orderNumber: string; summary: string }
} {
  const bodyText = input.bodyText
  const lower = bodyText.toLowerCase()

  if (PAYMENT_DECLINE_REGEX.test(lower) || PAYMENT_DECLINE_PHRASES.some((phrase) => lower.includes(phrase))) {
    return { declined: 'Store reported that the payment was declined.' }
  }
  if (CHECKOUT_ERROR_PHRASES.some((phrase) => lower.includes(phrase))) {
    return {}
  }
  if (input.hasCardInputVisible) {
    return {}
  }

  const attrOrder = normalizeOrderNumber(input.explicitOrderAttr)
  const textOrder = normalizeOrderNumber(input.explicitOrderText)
  const regexMatch = bodyText.match(
    /(?:order|confirmation)\s*(?:(?:confirmed|placed)\s*[:#]\s*|(?:#|number|no\.?|id|code)\s*[:#]?\s*|[:#]\s*)#?([A-Z0-9][A-Z0-9_-]{2,31})/i,
  )?.[1]
  const regexOrder = normalizeOrderNumber(regexMatch)

  const hasClearConfirmation = CLEAR_CONFIRMATION_PHRASES.some((phrase) => lower.includes(phrase))
  const orderNumber = attrOrder ?? textOrder ?? regexOrder

  if (orderNumber && (hasClearConfirmation || attrOrder !== null)) {
    return {
      confirmed: {
        orderNumber,
        summary: bodyText.slice(0, 280).replace(/\s+/g, ' ').trim(),
      },
    }
  }
  return {}
}

async function extractConfirmation(
  page: Page,
  card: IssuedCardSecret,
): Promise<{
  declined?: string
  confirmed?: { orderNumber: string; summary: string }
}> {
  const bodyText = redactCardSecrets(
    await page
      .locator('body')
      .innerText()
      .catch(() => ''),
    card,
  )
  const domSignals = await page
    .evaluate(() => {
      const attrEl = document.querySelector('[data-order-number]')
      const textEl = document.querySelector('#order-number, .order-number')
      const cardInput = document.querySelector<HTMLElement>(
        'input[autocomplete="cc-number"], input[name*="card_number" i], input[name*="cardnumber" i]',
      )
      const hasCardInputVisible = Boolean(cardInput && cardInput.offsetParent !== null)
      return {
        explicitOrderAttr: attrEl?.getAttribute('data-order-number') ?? null,
        explicitOrderText: textEl?.textContent ?? null,
        hasCardInputVisible,
      }
    })
    .catch(() => ({ explicitOrderAttr: null, explicitOrderText: null, hasCardInputVisible: false }))

  return parseCheckoutConfirmation({
    bodyText,
    explicitOrderAttr: domSignals.explicitOrderAttr ? redactCardSecrets(domSignals.explicitOrderAttr, card) : null,
    explicitOrderText: domSignals.explicitOrderText ? redactCardSecrets(domSignals.explicitOrderText, card) : null,
    hasCardInputVisible: domSignals.hasCardInputVisible,
  })
}

/**
 * Pure request policy evaluated by the CDP Fetch interceptor for every request and redirect hop.
 * Blocks unsafe/non-HTTPS/raw-IP destinations, private DNS targets, cross-origin PAN exfiltration
 * (redirected or direct), cross-origin redirected non-GET requests, and unapproved document domains.
 */
export function evaluateCheckoutRequestPolicy(input: {
  hopUrl: URL
  initialUrl: URL
  method: string
  postData?: string
  redirected: boolean
  isMainDocument: boolean
  card: IssuedCardSecret
  allowedDomains: readonly string[]
  allowLoopback: boolean
}): { allow: true } | { allow: false; blockReason?: string } {
  const { hopUrl, initialUrl, postData, redirected, isMainDocument, card, allowedDomains, allowLoopback } = input
  const method = input.method.toUpperCase()
  const hostAllowed =
    allowedDomains.length > 0 && matchesAllowedCheckoutHost(hopUrl.hostname, allowedDomains, allowLoopback)

  if (containsCardPan(hopUrl.href, card)) {
    return { allow: false, blockReason: 'Checkout blocked an unsafe request carrying payment details.' }
  }
  if (postData && containsCardPan(postData, card) && hopUrl.origin !== initialUrl.origin) {
    if (redirected || !hostAllowed) {
      return { allow: false, blockReason: 'Checkout blocked an unsafe cross-origin request carrying payment details.' }
    }
  }
  if (redirected && method !== 'GET' && method !== 'HEAD' && hopUrl.origin !== initialUrl.origin) {
    return { allow: false, blockReason: 'Checkout blocked a cross-origin redirect during form submission.' }
  }
  if (isMainDocument && allowedDomains.length > 0 && !hostAllowed) {
    return {
      allow: false,
      blockReason: 'Checkout redirected to an unapproved store domain. No card details were entered.',
    }
  }
  return { allow: true }
}

async function attachCheckoutNetworkGuard(
  page: Page,
  options: {
    initialUrl: URL
    card: IssuedCardSecret
    allowedDomains: readonly string[]
    allowLoopback: boolean
    verifiedHosts: Map<string, boolean>
    resolveHost?: HostResolver
  },
): Promise<{ blockedReason: () => string | null }> {
  const { initialUrl, card, allowedDomains, allowLoopback, verifiedHosts, resolveHost } = options
  let blocked: string | null = null
  const cdp = await page.context().newCDPSession(page)
  const mainFrameId = (await cdp.send('Page.getFrameTree')).frameTree.frame.id
  const seenNetworkIds = new Set<string>()

  const isHostPublic = async (hostname: string): Promise<boolean> => {
    const host = hostname.trim().toLowerCase().replace(/\.$/, '')
    if (allowLoopback && isLoopbackHost(host)) return true
    const cached = verifiedHosts.get(host)
    if (cached !== undefined) return cached
    try {
      await resolvePublicCheckoutHost(host, resolveHost)
      verifiedHosts.set(host, true)
      return true
    } catch {
      verifiedHosts.set(host, false)
      return false
    }
  }

  cdp.on('Network.loadingFinished', (event) => seenNetworkIds.delete(event.requestId))
  cdp.on('Network.loadingFailed', (event) => seenNetworkIds.delete(event.requestId))
  cdp.on('Fetch.requestPaused', async (event) => {
    const redirected =
      Boolean(event.redirectedRequestId) || (event.networkId !== undefined && seenNetworkIds.has(event.networkId))
    if (event.networkId) seenNetworkIds.add(event.networkId)
    const isMainDocument = event.resourceType === 'Document' && event.frameId === mainFrameId
    let allow = false

    try {
      const hopUrl = validateCheckoutUrl(event.request.url, allowLoopback)
      if (!hopUrl) {
        if (isMainDocument && !blocked) {
          blocked = 'Checkout redirected to an unsafe or non-HTTPS address. No card details were entered.'
        }
      } else if (!(await isHostPublic(hopUrl.hostname))) {
        if (isMainDocument && !blocked) {
          blocked = 'Checkout redirected to a private or non-public address. No card details were entered.'
        }
      } else {
        const decision = evaluateCheckoutRequestPolicy({
          hopUrl,
          initialUrl,
          method: event.request.method,
          postData: event.request.postData,
          redirected,
          isMainDocument,
          card,
          allowedDomains,
          allowLoopback,
        })
        if (decision.allow) {
          allow = true
        } else if (decision.blockReason && !blocked) {
          blocked = decision.blockReason
        }
      }
    } catch {
      if (isMainDocument && !blocked) {
        blocked = 'Checkout blocked an invalid navigation destination. No card details were entered.'
      }
    }

    const reply = allow
      ? cdp.send('Fetch.continueRequest', { requestId: event.requestId })
      : cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' })
    void reply.catch(() => {})
  })

  await cdp.send('Network.enable')
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
  return { blockedReason: () => blocked }
}

function verifyCheckoutPageOrigin(
  currentUrl: string,
  allowedDomains: readonly string[],
  allowLoopback: boolean,
  blockedReason: string | null,
): string | null {
  if (blockedReason) return blockedReason
  const parsed = validateCheckoutUrl(currentUrl, allowLoopback)
  if (!parsed) {
    return 'Checkout landed on an unsafe or non-HTTPS page. No card details were entered.'
  }
  if (allowedDomains.length > 0 && !matchesAllowedCheckoutHost(parsed.hostname, allowedDomains, allowLoopback)) {
    return 'Checkout landed on an unapproved store domain. No card details were entered.'
  }
  return null
}

/**
 * Execute a real web checkout in Sky's private virtual browser:
 * - Uses Xvfb virtual framebuffer on Linux (headed Chromium inside Xvfb so sites don't bot-block headless mode).
 * - Uses Sky's persistent checkout profile so saved store sign-ins survive across runs.
 * - Validates public HTTPS URLs, pins DNS to verified public IPv4 addresses, and inspects every redirect via CDP Fetch.
 * - Injects Privacy.com PAN/exp/CVV and private delivery address strictly via Playwright DOM handles.
 * - Fails closed before paying if the checkout total is missing or increased, origin is unapproved, or a CAPTCHA/3DS appears.
 */
export async function executeVirtualBrowserCheckout(input: CheckoutBrowserInput): Promise<MerchantSubmitResult> {
  const allowLoopback = Boolean(input.allowLoopbackForTest)
  const allowedDomains = input.allowedDomains ?? []
  const url = validateCheckoutUrl(input.order.item.url, allowLoopback)
  if (!url) {
    return {
      status: 'needs_input',
      message:
        'A valid public HTTPS product or checkout URL is required for browser checkout. Open the store to finish manually.',
    }
  }
  if (allowedDomains.length > 0 && !matchesAllowedCheckoutHost(url.hostname, allowedDomains, allowLoopback)) {
    return {
      status: 'needs_input',
      message: 'Checkout URL is not on an approved store domain. No card details were entered.',
    }
  }

  const profileDir = input.profileDir ?? SKY_CHECKOUT_BROWSER_PROFILE
  const executablePath = await browserBinary()
  if (!executablePath) {
    return {
      status: 'needs_input',
      message: 'Chromium is not installed for virtual browser checkout. Run Playwright install or finish at the store.',
    }
  }

  const vdisplay = await ensureVirtualDisplay()
  const headless =
    input.headless !== undefined && process.platform !== 'linux'
      ? input.headless
      : resolveBrowserHeadless(input.headless, vdisplay.display)

  let releaseProfile: (() => Promise<void>) | undefined
  let context: BrowserContext | undefined
  let submissionStarted = false
  let guardBlockedReason: () => string | null = () => null

  try {
    const { resolverRule, verifiedHosts } = await resolveCheckoutHostRules(
      url,
      allowedDomains,
      allowLoopback,
      input.resolveHost,
    )

    releaseProfile = await acquireBrowserProfile(profileDir, input.signal)
    await prepareBrowserProfile(profileDir)
    input.signal?.throwIfAborted()

    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) env[k] = v
    }
    if (vdisplay.display) env.DISPLAY = vdisplay.display

    context = await chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless,
      chromiumSandbox: true,
      env,
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
      viewport: { width: 1440, height: 900 },
      ignoreDefaultArgs: ['--enable-automation'],
      args: [
        '--disable-blink-features=AutomationControlled',
        '--window-size=1440,900',
        resolverRule,
        '--no-proxy-server',
        '--disable-quic',
        '--disable-background-networking',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
      timeout: 30_000,
    })
    context.setDefaultTimeout(10_000)

    // Block WebSockets, service workers, and any request emitted from unguarded popups before loading remote content.
    await context.routeWebSocket('**/*', (ws) => ws.close())
    const page = context.pages()[0] ?? (await context.newPage())
    await context.route('**/*', async (route) => {
      let source: Page | undefined
      try {
        source = route.request().frame().page()
      } catch {
        /* A popup's first request has no Page yet; abort before any packet leaves. */
      }
      if (!source || source !== page) {
        await route.abort().catch(() => {})
        return
      }
      await route.fallback().catch(() => {})
    })
    context.on('page', (popup) => {
      if (popup !== page) void popup.close().catch(() => {})
    })

    const guard = await attachCheckoutNetworkGuard(page, {
      initialUrl: url,
      card: input.card,
      allowedDomains,
      allowLoopback,
      verifiedHosts,
      resolveHost: input.resolveHost,
    })
    guardBlockedReason = guard.blockedReason

    const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 25_000 })
    const initialOriginError = verifyCheckoutPageOrigin(
      page.url(),
      allowedDomains,
      allowLoopback,
      guard.blockedReason(),
    )
    if (initialOriginError) {
      return { status: 'needs_input', message: initialOriginError }
    }
    if (!response || response.status() >= 400) {
      return {
        status: 'needs_input',
        message: `Store returned HTTP ${response?.status() ?? 'error'} while opening checkout. Finish at the store.`,
      }
    }

    const saveShot = async (tag: string): Promise<string | undefined> => {
      if (!input.screenshotsDir) return undefined
      await mkdir(input.screenshotsDir, { recursive: true, mode: 0o700 })
      const outPath = path.join(input.screenshotsDir, `${input.order.id}_${tag}.png`)
      await page.screenshot({ path: outPath, fullPage: false }).catch(() => undefined)
      return outPath
    }

    // 1. Check for CAPTCHA / human verification (never bypass!).
    const challenge = await detectCaptchaOrChallenge(page)
    if (challenge) {
      const screenshotPath = await saveShot('challenge')
      return {
        status: 'needs_input',
        screenshotPath,
        message: `${challenge} Complete checkout directly at the store — Sky never bypasses CAPTCHA or anti-bot gates.`,
      }
    }

    // 2. If landing on a product or cart page, advance through obvious checkout step buttons (up to 2 steps).
    for (let step = 0; step < 2; step++) {
      const hasCard = await page
        .locator(
          'input[autocomplete="cc-number"], input[name*="card" i], iframe[src*="stripe"], iframe[src*="braintree"]',
        )
        .first()
        .isVisible()
        .catch(() => false)
      if (hasCard) break
      const clicked = await clickCheckoutStepButtonIfNeeded(page)
      if (!clicked) break
      const stepOriginError = verifyCheckoutPageOrigin(page.url(), allowedDomains, allowLoopback, guard.blockedReason())
      if (stepOriginError) {
        return { status: 'needs_input', message: stepOriginError }
      }
      const postChallenge = await detectCaptchaOrChallenge(page)
      if (postChallenge) {
        const screenshotPath = await saveShot('challenge')
        return {
          status: 'needs_input',
          screenshotPath,
          message: `${postChallenge} Complete checkout directly at the store.`,
        }
      }
    }

    // 3. Re-verify final page origin and displayed checkout total BEFORE touching any address, billing, or card field!
    const preFillOriginError = verifyCheckoutPageOrigin(
      page.url(),
      allowedDomains,
      allowLoopback,
      guard.blockedReason(),
    )
    if (preFillOriginError) {
      return { status: 'needs_input', message: preFillOriginError }
    }

    const displayedTotalMinor = await readDisplayedTotalMinor(page)
    if (displayedTotalMinor === null) {
      const screenshotPath = await saveShot('total-unverified')
      return {
        status: 'needs_input',
        screenshotPath,
        message:
          'Could not verify the final checkout total on the store page before payment. No card details were entered — finish checkout directly at the store.',
      }
    }
    if (displayedTotalMinor > input.order.pricing.totalMinor) {
      const screenshotPath = await saveShot('price-change')
      return {
        status: 'price_changed',
        newTotalMinor: displayedTotalMinor,
        screenshotPath,
        message: `Store checkout total rose to $${(displayedTotalMinor / 100).toFixed(2)} before payment. No card details were entered and no order was submitted.`,
      }
    }

    // 4. Fill shipping/billing + card details directly into verified Playwright handles (never exposed to LLM).
    if (!(await fillShippingAndBilling(page, input.address, input.billing, allowedDomains, allowLoopback))) {
      return {
        status: 'needs_input',
        message:
          'Could not verify the checkout email. No card details were entered. Check the contact in Money or finish at the store.',
      }
    }
    const cardholderName =
      input.billing?.entityName || input.address?.recipientLine || input.address?.personName || 'Cardholder'
    const filled = await fillCardFields(
      page,
      input.card,
      cardholderName,
      input.address?.postalCode,
      allowedDomains,
      allowLoopback,
    )
    if (!filled.panFilled || !filled.cvvFilled) {
      const screenshotPath = await saveShot('form-missing')
      return {
        status: 'needs_input',
        screenshotPath,
        message:
          'Could not locate standard payment card fields on this checkout page. Finish at the store or sign in to the store first.',
      }
    }

    // 5. Re-verify origin, then locate & click final submit button once.
    const preSubmitOriginError = verifyCheckoutPageOrigin(
      page.url(),
      allowedDomains,
      allowLoopback,
      guard.blockedReason(),
    )
    if (preSubmitOriginError) {
      return { status: 'needs_input', message: preSubmitOriginError }
    }

    const submitBtn = await findSubmitButton(page)
    if (!submitBtn) {
      const screenshotPath = await saveShot('submit-missing')
      return {
        status: 'needs_input',
        screenshotPath,
        message: 'Filled checkout details, but could not identify a single Place Order button. Finish at the store.',
      }
    }

    submissionStarted = true
    try {
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => null),
        submitBtn.click({ timeout: 10_000 }),
      ])
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => null)
    } catch {
      return {
        status: 'unconfirmed',
        message:
          'Checkout submission started but the store did not answer in time. Check order status before retrying — no second order will be placed.',
      }
    }

    // 6. Inspect post-submit page for 3DS challenge, decline, or verified order confirmation.
    const postSubmitChallenge = await detectCaptchaOrChallenge(page)
    if (postSubmitChallenge) {
      const screenshotPath = await saveShot('3ds-challenge')
      return {
        status: 'unconfirmed',
        screenshotPath,
        message: `${postSubmitChallenge} Complete verification at the store and then run Check order status.`,
      }
    }

    const outcome = await extractConfirmation(page, input.card)
    if (outcome.declined) {
      return {
        status: 'declined',
        message: outcome.declined,
      }
    }
    if (outcome.confirmed) {
      const screenshotPath = await saveShot('confirmed')
      return {
        status: 'confirmed',
        orderNumber: outcome.confirmed.orderNumber,
        receiptRef: `web-${outcome.confirmed.orderNumber.toLowerCase()}`,
        screenshotPath,
        message: `Store confirmed order #${outcome.confirmed.orderNumber} via virtual browser.`,
      }
    }

    const screenshotPath = await saveShot('unconfirmed')
    return {
      status: 'unconfirmed',
      screenshotPath,
      message:
        'Order submission was sent, but no order confirmation number was detected on the page. Check store orders and Privacy transactions before retrying.',
    }
  } catch (err) {
    const blocked = guardBlockedReason()
    if (blocked && !submissionStarted) {
      return {
        status: 'needs_input',
        message: blocked,
      }
    }
    return {
      status: submissionStarted ? 'unconfirmed' : 'needs_input',
      message: safeCheckoutErrorMessage(err, input.card, submissionStarted),
    }
  } finally {
    await context?.close().catch(() => {})
    await releaseProfile?.().catch(() => {})
    await vdisplay.close().catch(() => {})
  }
}
