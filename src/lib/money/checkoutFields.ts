import type { ElementHandle, Page } from 'playwright'

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement

// Prefer explicit shipping fields and skip ambiguous matches. A handle stays bound to this document
// even if the checkout navigates while Playwright is waiting for the control.
export async function shippingField(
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
        // Checkout pages can give invisible autofill mirrors the exact tokens and dimensions of a real field.
        if (
          field.matches(':disabled, [readonly]') ||
          field.closest('[hidden], [inert], [aria-hidden="true" i]') ||
          (key === 'email'
            ? !(field instanceof HTMLInputElement && ['text', 'email'].includes(field.type))
            : field instanceof HTMLInputElement && !['text', 'tel', 'number'].includes(field.type)) ||
          !field.getClientRects().length ||
          getComputedStyle(field).visibility !== 'visible'
        )
          continue
        const tokens = (field.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/)
        const keys = [field.name, field.id].map((value) => value.toLowerCase().replace(/[^a-z0-9]/g, ''))
        if (key === 'email') {
          const intent = /newsletter|marketing|subscribe|signup|login|signin/i
          const form = field.form
          if (
            keys.some((k) => intent.test(k)) ||
            (form && [form.id, form.name, form.getAttribute('action') ?? ''].some((k) => intent.test(k)))
          )
            continue
        }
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
          if (!matched && !(key === 'email' && field.type === 'email' && keys.every((k) => !k))) continue
        }
        candidates.push({ field, score: Number(shipping) * 4 + Number(exact) * 2 + Number(field.tabIndex >= 0) })
      }
      candidates.sort((a, b) => b.score - a.score)
      if (candidates.length > 1 && candidates[0].score === candidates[1].score) {
        if (key === 'email') throw new Error('Ambiguous checkout email.')
        return null
      }
      return candidates[0]?.field ?? null
    },
    { href, key, names },
  )
  const field = handle.asElement()
  if (!field) await handle.dispose()
  return field
}

export async function fillCheckoutEmail(page: Page, href: string, email?: string): Promise<boolean> {
  try {
    const field = await shippingField(page, href, 'email', ['email', 'emailaddress', 'contactemail', 'customeremail'])
    if (!field) return true
    try {
      if (!email) return !(await field.evaluate((el) => el.matches(':required, [aria-required=true]')))
      if (page.url() !== href) return false
      await field.fill(email, { timeout: 3000 })
      return page.url() === href && (await field.inputValue()) === email
    } finally {
      await field.dispose()
    }
  } catch {
    // Browser error messages may contain the email that was passed to fill().
    return false
  }
}
