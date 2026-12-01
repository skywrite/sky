import './ReminderExpiryNotice.css'
import {
  formatReminderExpiryShort,
  reminderExpiryUrgency,
  type ReminderExpiryUrgency,
} from '#lib/nbfs/reminderExpiry.ts'

export interface ExpiringReminderSummaryItem {
  text: string
  remainingMs: number
}

/**
 * In-app notification banner inside the Reminders card when one or more reminders
 * are dropping within 24 hours, highlighting the soonest rounded-hour window.
 */
export function ReminderExpiryNotice({ items }: { items: ExpiringReminderSummaryItem[] }) {
  if (items.length === 0) return null
  const sorted = [...items].sort((a, b) => a.remainingMs - b.remainingMs)
  const earliest = sorted[0]
  const urgency: ReminderExpiryUrgency = reminderExpiryUrgency(earliest.remainingMs)
  const earliestLabel = formatReminderExpiryShort(earliest.remainingMs)

  let headline: string
  if (sorted.length === 1) {
    headline = earliestLabel === 'soon' ? '1 reminder expiring soon' : `1 reminder expiring in ${earliestLabel}`
  } else {
    const allSame = sorted.every((item) => formatReminderExpiryShort(item.remainingMs) === earliestLabel)
    headline = allSame
      ? earliestLabel === 'soon'
        ? `${sorted.length} reminders expiring soon`
        : `${sorted.length} reminders expiring in ${earliestLabel}`
      : earliestLabel === 'soon'
        ? `${sorted.length} reminders expiring within 24 hours · earliest soon`
        : `${sorted.length} reminders expiring within 24 hours · earliest in ${earliestLabel}`
  }

  return (
    <div className="sky-reminder-expiry-notice" data-urgency={urgency} role="status" aria-live="polite">
      <span className="sky-reminder-expiry-dot" aria-hidden="true" />
      <span className="sky-reminder-expiry-notice-text">{headline}</span>
    </div>
  )
}
