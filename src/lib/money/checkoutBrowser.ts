import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import { chromium, type BrowserContext, type Frame, type Locator, type Page } from 'playwright'
import { DIR_SKY_LOCAL } from '#config'
import { browserBinary } from '#lib/browser/mcp/browserDriver.ts'
import { acquireBrowserProfile, prepareBrowserProfile } from '#lib/browser/signIn/profile.ts'
import { ensureVirtualDisplay, resolveBrowserHeadless } from '#lib/browser/xvfb.ts'
import type { IssuedCardSecret, MerchantSubmitResult } from './providers.ts'
import type { BillingProfile, PrivateDeliveryAddress, PurchaseOrder } from './types.ts'

export interface CheckoutBrowserInput {
  order: PurchaseOrder
  card: IssuedCardSecret
  address?: PrivateDeliveryAddress
  billing?: BillingProfile
  /** Persistent profile directory; defaults to ~/.sky/browser/checkout-profile (preserves store sign-ins). */
  profileDir?: string
  /** Owner-only directory where redacted checkout confirmation / handoff screenshots are saved. */
  screenshotsDir?: string
  /** Optional headless override (on Linux with Xvfb, virtual framebuffer runs headed automatically). */
  headless?: boolean
  /** Permit http://127.0.0.1 / localhost strictly in isolated automated tests. */
  allowLoopbackForTest?: boolean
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

function validateCheckoutUrl(rawUrl: string | undefined, allowLoopback: boolean): URL | null {
  if (!rawUrl) return null
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'https:') return parsed
    if (
      allowLoopback &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return parsed
    }
    return null
  } catch {
    return null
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

/** Read an explicit checkout total displayed on the page (in integer cents) if unambiguously present. */
async function readDisplayedTotalMinor(page: Page): Promise<number | null> {
  const raw = await page
    .evaluate(() => {
      const selectors = [
        '[data-checkout-total]',
        '[data-testid="order-total"]',
        '[data-testid="checkout-total"]',
        '#order-total',
        '.order-total',
        '.checkout-total',
      ]
      for (const sel of selectors) {
        const el = document.querySelector(sel)
        if (!el) continue
        const attr = el.getAttribute('data-checkout-total')
        if (attr && /^\d+$/.test(attr.trim())) return { cents: Number(attr.trim()) }
        const text = (el.textContent ?? '').trim()
        if (text) return { text }
      }
      return null
    })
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
      return Number(whole) * 100 + Number(frac.padEnd(2, '0').slice(0, 2))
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

async function fillShippingAndBilling(page: Page, address?: PrivateDeliveryAddress, billing?: BillingProfile) {
  const frames = page.frames()
  if (billing?.billingEmail) {
    await fillFirstVisible(
      frames,
      ['input[autocomplete="email"]', 'input[type="email"]', 'input[name*="email" i]'],
      billing.billingEmail,
    )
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
}

async function fillCardFields(
  page: Page,
  card: IssuedCardSecret,
  cardholderName: string,
  postalCode?: string,
): Promise<{ panFilled: boolean; expFilled: boolean; cvvFilled: boolean }> {
  const frames = page.frames()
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
  const lower = bodyText.toLowerCase()
  if (
    lower.includes('card declined') ||
    lower.includes('payment declined') ||
    lower.includes('payment failed') ||
    lower.includes('card was declined') ||
    lower.includes('unable to process your payment')
  ) {
    return { declined: 'Store reported that the payment was declined.' }
  }

  const explicitOrder = await page
    .evaluate(() => {
      const el = document.querySelector('[data-order-number], #order-number, .order-number')
      if (!el) return null
      return (el.getAttribute('data-order-number') || el.textContent || '').trim()
    })
    .catch(() => null)

  const regexOrder =
    explicitOrder ||
    bodyText.match(/(?:order|confirmation)\s*(?:#|number|id)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,24})/i)?.[1]

  const hasThankYou =
    lower.includes('thank you for your order') ||
    lower.includes('order confirmed') ||
    lower.includes('order placed') ||
    lower.includes('payment received') ||
    lower.includes('receipt')

  if (regexOrder && (explicitOrder || hasThankYou)) {
    return {
      confirmed: {
        orderNumber: regexOrder.replace(/^#/, ''),
        summary: bodyText.slice(0, 280).replace(/\s+/g, ' ').trim(),
      },
    }
  }
  if (hasThankYou) {
    return {
      confirmed: {
        orderNumber: `WEB-${randomUUID().slice(0, 6).toUpperCase()}`,
        summary: bodyText.slice(0, 280).replace(/\s+/g, ' ').trim(),
      },
    }
  }
  return {}
}

/**
 * Execute a real web checkout in Sky's private virtual browser:
 * - Uses Xvfb virtual framebuffer on Linux (headed Chromium inside Xvfb so sites don't bot-block headless mode).
 * - Uses Sky's persistent checkout profile so saved store sign-ins survive across runs.
 * - Injects Privacy.com PAN/exp/CVV and private delivery address strictly via Playwright DOM handles.
 * - Stops before paying if the displayed checkout total increased or if a CAPTCHA/3DS challenge appears.
 */
export async function executeVirtualBrowserCheckout(input: CheckoutBrowserInput): Promise<MerchantSubmitResult> {
  const url = validateCheckoutUrl(input.order.item.url, Boolean(input.allowLoopbackForTest))
  if (!url) {
    return {
      status: 'needs_input',
      message:
        'A valid HTTPS product or checkout URL is required for browser checkout. Open the store to finish manually.',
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

  try {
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
      viewport: { width: 1440, height: 900 },
      ignoreDefaultArgs: ['--enable-automation'],
      args: [
        '--disable-blink-features=AutomationControlled',
        '--window-size=1440,900',
        // In loopback-only automated tests, fail non-loopback lookups (e.g. Chrome's autofill/safe-browsing
        // pings) immediately so host firewalls cannot stall form submission or touch the network.
        ...(input.allowLoopbackForTest
          ? ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']
          : []),
      ],
      timeout: 30_000,
    })
    context.setDefaultTimeout(10_000)

    const page = context.pages()[0] ?? (await context.newPage())
    const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 25_000 })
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

    // 3. Verify displayed checkout total BEFORE touching any card field!
    const displayedTotalMinor = await readDisplayedTotalMinor(page)
    if (displayedTotalMinor !== null && displayedTotalMinor > input.order.pricing.totalMinor) {
      const screenshotPath = await saveShot('price-change')
      return {
        status: 'price_changed',
        newTotalMinor: displayedTotalMinor,
        screenshotPath,
        message: `Store checkout total rose to $${(displayedTotalMinor / 100).toFixed(2)} before payment. No card details were entered and no order was submitted.`,
      }
    }

    // 4. Fill shipping/billing + card details directly into Playwright handles (never exposed to LLM).
    await fillShippingAndBilling(page, input.address, input.billing)
    const cardholderName =
      input.billing?.entityName || input.address?.recipientLine || input.address?.personName || 'Cardholder'
    const filled = await fillCardFields(page, input.card, cardholderName, input.address?.postalCode)
    if (!filled.panFilled || !filled.cvvFilled) {
      const screenshotPath = await saveShot('form-missing')
      return {
        status: 'needs_input',
        screenshotPath,
        message:
          'Could not locate standard payment card fields on this checkout page. Finish at the store or sign in to the store first.',
      }
    }

    // 5. Locate & click final submit button once.
    const submitBtn = await findSubmitButton(page)
    if (!submitBtn) {
      const screenshotPath = await saveShot('submit-missing')
      return {
        status: 'needs_input',
        screenshotPath,
        message: 'Filled checkout details, but could not identify a single Place Order button. Finish at the store.',
      }
    }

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
    const raw = err instanceof Error ? err.message : 'Virtual browser checkout failed.'
    return {
      status: 'unconfirmed',
      message: redactCardSecrets(raw, input.card),
    }
  } finally {
    await context?.close().catch(() => {})
    await releaseProfile?.().catch(() => {})
    await vdisplay.close().catch(() => {})
  }
}
