import type { ElementHandle, Page } from 'playwright'
import type { ShippingDetails } from '#lib/money/cardProtocol.ts'

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement

// Prefer explicit shipping fields and skip ambiguous matches. A handle stays bound to this document
// even if the checkout navigates while Playwright is waiting for the control.
async function shippingField(
  page: Page,
  href: string,
  key: string,
  names: string[],
): Promise<ElementHandle<Control> | null> {
  const handle = await page.evaluateHandle(
    ({ href, key, names }) => {
      if (location.href !== href) throw new Error('Checkout changed.')
      const candidates: { field: Control; score: number }[] = []
      for (const field of document.querySelectorAll<Control>('input, select, textarea')) {
        if (
          field.matches(':disabled, [readonly]') ||
          (field instanceof HTMLInputElement && !['text', 'tel', 'number'].includes(field.type)) ||
          !field.getClientRects().length ||
          getComputedStyle(field).visibility !== 'visible'
        )
          continue
        const tokens = (field.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/)
        const keys = [field.name, field.id].map((value) => value.toLowerCase().replace(/[^a-z0-9]/g, ''))
        if (
          tokens.includes('billing') ||
          keys.some((k) => k.includes('billing')) ||
          field.closest('[id*="billing" i], [name*="billing" i]') ||
          tokens.some((t) => t.startsWith('cc-'))
        )
          continue
        const shipping =
          tokens.includes('shipping') ||
          keys.some((k) => k.includes('shipping')) ||
          !!field.closest('[id*="shipping" i], [name*="shipping" i]')
        const exact = tokens.includes(key) || (key === 'country' && tokens.includes('country-name'))
        if (!exact) {
          if (tokens.some((t) => t && !['on', 'off', 'shipping'].includes(t) && !t.startsWith('section-'))) continue
          const matched = keys.some((k) =>
            names.some(
              (name) =>
                k === name ||
                k === 'shipping' + name ||
                k === 'shippingaddress' + name ||
                k === 'checkoutshippingaddress' + name,
            ),
          )
          if (!matched) continue
        }
        candidates.push({ field, score: Number(shipping) * 2 + Number(exact) })
      }
      candidates.sort((a, b) => b.score - a.score)
      return candidates[0]?.score === candidates[1]?.score ? null : (candidates[0]?.field ?? null)
    },
    { href, key, names },
  )
  const field = handle.asElement()
  if (!field) await handle.dispose()
  return field
}

export async function fillShippingFields(page: Page, href: string, address: ShippingDetails) {
  const missing: string[] = []
  let countryCode = address.country
  async function fill(key: string, names: string[], value: string | undefined, optional = false) {
    const field = await shippingField(page, href, key, names)
    if (!field) {
      if (!optional && value) missing.push(key)
      return false
    }
    try {
      if (!value) {
        if (await field.evaluate((el) => el.matches(':required, [aria-required=true]'))) missing.push(key)
        return true
      }
      if (page.url() !== href) throw new Error('Checkout changed.')
      const options = await field.evaluate((el) =>
        el instanceof HTMLSelectElement
          ? Array.from(el.options, (option) => ({ label: option.label, value: option.value }))
          : null,
      )
      let expected = value
      if (options) {
        const normalized = value.trim().toLowerCase()
        const option = options.find(
          (o) =>
            o.value.toLowerCase() === normalized ||
            o.label.trim().toLowerCase() === normalized ||
            (key === 'address-level1' && o.value.toLowerCase() === countryCode.toLowerCase() + '-' + normalized),
        )
        if (!option) {
          missing.push(key)
          return true
        }
        expected = option.value
        if (key === 'country' && /^[a-z]{2}$/i.test(expected)) countryCode = expected
        await field.selectOption({ value: expected }, { timeout: 3000 })
      } else {
        await field.fill(value, { timeout: 3000 })
      }
      // A merchant may silently truncate a number or street. Let the caller resolve mismatches privately.
      const actual = await field.inputValue()
      const matches = key === 'tel' ? actual.replace(/\D/g, '') === expected.replace(/\D/g, '') : actual === expected
      if (!actual || !matches) missing.push(key)
      return true
    } finally {
      await field.dispose()
    }
  }

  // Country changes often replace the remaining controls. Locate each one after the preceding change.
  await fill('country', ['country', 'countrycode'], address.country)
  if (!(await fill('name', ['name', 'fullname', 'recipientname'], address.recipientLine, true))) {
    const [first, ...rest] = address.recipientLine.split(/\s+/)
    await fill('given-name', ['firstname', 'givenname'], first)
    await fill('family-name', ['lastname', 'familyname', 'surname'], rest.join(' '))
  }
  const street = [address.line1, address.line2].filter(Boolean).join(', ')
  if (!(await fill('street-address', [], street, true))) {
    await fill('address-line1', ['address1', 'addressline1', 'street', 'streetaddress'], address.line1)
    await fill('address-line2', ['address2', 'addressline2', 'apartment', 'unit'], address.line2)
  }
  await fill('address-level2', ['city', 'locality', 'town'], address.locality)
  await fill('address-level1', ['state', 'region', 'province', 'provincecode'], address.region)
  await fill('postal-code', ['zip', 'zipcode', 'postalcode', 'postcode'], address.postalCode)
  await fill('tel', ['phone', 'telephone', 'phonenumber'], address.phone, true)
  if (page.url() !== href) throw new Error('Checkout changed.')
  return { filled: missing.length === 0, missing }
}
