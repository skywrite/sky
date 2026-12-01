import type { Page } from 'playwright'

export function calendarGuestRow(page: Page, email: string) {
  return page
    .getByRole('tabpanel', { name: 'Guests', exact: true })
    .locator(`[role="treeitem"][data-email=${JSON.stringify(email)} i]`)
}

/** Autocomplete can still show the previous query when Enter is pressed. Select the exact email instead. */
export async function addCalendarGuest(page: Page, email: string, organizers: string[] = []): Promise<void> {
  const row = calendarGuestRow(page, email)
  if (await row.isVisible()) return
  const before = await calendarGuestEmails(page)
  const panel = page.getByRole('tabpanel', { name: 'Guests', exact: true })
  const input = panel.getByRole('combobox', { name: 'Guests', exact: true })
  const escaped = email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Calendar renders the autocomplete menu outside the Guests panel.
  const choice = page.getByRole('option', { name: new RegExp(`(?:^|\\s|<)${escaped}(?:$|\\s|>)`, 'i') }).first()
  try {
    await input.fill(email)
    await choice.click()
  } catch {
    throw new Error(`Google Calendar could not select ${email} from its guest suggestions. Nothing was saved.`)
  }
  let retained = false
  try {
    await row.waitFor({ state: 'visible' })
    await input.evaluate((element) => element.blur())
    // Calendar can show an optimistic row, then drop it while resolving the contact.
    // Check this guest before entering the next one. The full list is checked again at Save.
    await page.waitForTimeout(400)
    retained = await row.isVisible()
  } catch {
    // Read what Calendar retained so the error can identify changed addresses.
  }
  await verifyCalendarGuests(page, [...before, email], organizers)
  if (retained) return
  throw new Error(
    `Sky could not verify the Calendar guest row for ${email}. Return to the draft to review it. Nothing was saved.`,
  )
}

export async function calendarGuestEmails(page: Page): Promise<string[]> {
  try {
    return await page
      .getByRole('tabpanel', { name: 'Guests', exact: true })
      .evaluate((panel) =>
        Array.from(panel.querySelectorAll('[role="treeitem"][data-email]'), (item) =>
          item.getAttribute('data-email')!.toLowerCase(),
        ),
      )
  } catch {
    throw new Error(
      'Sky could not read the Google Calendar guest list. Return to the draft and try again. Nothing was saved.',
    )
  }
}

export async function verifyCalendarGuests(page: Page, expected: string[], organizers: string[]) {
  const ignored = new Set(organizers.map((email) => email.toLowerCase()))
  const guestSet = (emails: string[]) =>
    new Set(emails.map((email) => email.toLowerCase()).filter((email) => !ignored.has(email)))
  const wanted = guestSet(expected)
  const found = guestSet(await calendarGuestEmails(page))
  const missing = [...wanted].filter((email) => !found.has(email))
  const extra = [...found].filter((email) => !wanted.has(email))
  if (!missing.length && !extra.length) return
  const differences = [
    missing.length ? `Google Calendar’s guest list is missing ${missing.join(', ')}.` : '',
    extra.length ? `Calendar also lists ${extra.join(', ')}.` : '',
    'Return to the draft to review the guest addresses. Nothing was saved.',
  ]
  throw new Error(differences.filter(Boolean).join(' '))
}
