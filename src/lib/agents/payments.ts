import process from 'node:process'
import type { Page } from 'playwright'
import type { CardAction, CardInput, CardSummary, ShippingDetails } from '#lib/money/cardProtocol.ts'
import type { IssuedCardSecret } from '#lib/money/providers.ts'
import { requestBroker } from './broker/client.ts'

export { waitForPerson, wait_for_person } from './waitForPerson.ts'

type Transport = (action: CardAction) => Promise<{
  ok: boolean
  message: string
  payment?: CardSummary
  fields?: IssuedCardSecret
  shipping?: ShippingDetails
}>

async function shippingDetails(checkoutOrigin: string, send: Transport) {
  const result = await send({ op: 'payments.shippingDetails', checkoutOrigin })
  if (!result.ok || !result.shipping) throw new Error(result.message)
  return result.shipping
}

/** Guest server API. Bind card requests to the registered app. Shipping access belongs to the agent. */
export function appPayments(slug: string, send: Transport = requestBroker) {
  async function call(action: CardAction) {
    const response = await send(action)
    if (!response.ok || !response.payment) throw new Error(response.message)
    return response.payment
  }
  return {
    /** Private server code only. Never return this object to a frame, chat, log or model. */
    shippingDetails: (input: { checkoutOrigin: string }) => shippingDetails(input.checkoutOrigin, send),
    requestCard: (input: Omit<CardInput, 'slug' | 'currency'>) =>
      call({ ...input, op: 'payments.requestCard', slug, currency: 'USD' }),
    status: (id: string) => call({ op: 'payments.status', id }),
    cancel: (id: string) => call({ op: 'payments.cancel', id }),
  }
}
export const payments = appPayments(process.env.SKY_APP_SLUG ?? '')

/** Quote shipping in the agent's existing browser before requesting a card. Never submit or return field values. */
export async function fillShipping(
  page: Page,
  options: { checkoutOrigin?: string } = {},
  send: Transport = requestBroker,
) {
  const { validateCheckoutUrl } = await import('#lib/money/checkoutBrowser.ts')
  const { fillShippingFields } = await import('./shipping.ts')
  const href = page.url()
  const url = validateCheckoutUrl(href, false)
  if (!url || (options.checkoutOrigin !== undefined && url.origin !== options.checkoutOrigin))
    throw new Error('Open the expected public HTTPS merchant checkout before filling shipping details.')
  const address = await shippingDetails(url.origin, send)
  try {
    return await fillShippingFields(page, href, address)
  } catch {
    // Playwright failures may include field values in the call log.
    throw new Error('Could not verify the shipping form. Check the current checkout and any partially filled fields.')
  }
}

/** For a guest checkout script holding its own Playwright page. No submit and no card values in the result.
 * The guest controls this browser. This prevents accidental disclosure to a model, not inspection by guest code. */
export async function fillPayment(
  page: Page,
  id: string,
  options: { totalSelector?: string; fieldOrigin?: string } = {},
  send: Transport = requestBroker,
) {
  const { visibleCheckoutTotal, fillCardFields, validateCheckoutUrl } = await import('#lib/money/checkoutBrowser.ts')
  const url = validateCheckoutUrl(page.url(), false)
  const readTotal = () => visibleCheckoutTotal(page, options.totalSelector)
  const total = await readTotal()
  if (!url || !total) throw new Error('Open the public HTTPS checkout and verify the displayed total before filling.')
  const fieldOrigin = options.fieldOrigin ?? url.origin
  if (
    validateCheckoutUrl(fieldOrigin, false)?.origin !== fieldOrigin ||
    !page.frames().some((frame) => validateCheckoutUrl(frame.url(), false)?.origin === fieldOrigin)
  )
    throw new Error('Open the verified payment fields before filling.')
  const result = await send({ op: 'payments.fill', id, origin: url.origin, amountMinor: total })
  if (!result.ok || !result.fields) throw new Error(result.message)
  // Never echo a browser error. Playwright call logs can include the value being filled.
  try {
    if (page.url() === url.href && (await readTotal()) === total) {
      const filled = await fillCardFields(page, result.fields, '', undefined, [], false, fieldOrigin)
      if (
        filled.panFilled &&
        filled.cvvFilled &&
        filled.expFilled &&
        page.url() === url.href &&
        (await readTotal()) === total
      )
        return { filled: true, amountMinor: total }
    }
  } catch {
    // Return one fixed diagnostic below, including after a navigation or partial fill.
  }
  throw new Error('Could not verify the filled checkout. Stop and check payment status before retrying.')
}
