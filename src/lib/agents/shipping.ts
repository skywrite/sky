import type { Page } from 'playwright'
import type { ShippingDetails } from '#lib/money/cardProtocol.ts'
import { fillCheckoutEmail, shippingField } from '#lib/money/checkoutFields.ts'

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
  if (!(await fillCheckoutEmail(page, href, address.email))) missing.push('email')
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
