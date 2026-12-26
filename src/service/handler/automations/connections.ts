import type { AvailableConnection } from '#lib/automations/setupTypes.ts'
import { listAccountEmails } from '#lib/google/mod.ts'
import type { ConnectionsHost } from '../settings/connections.ts'

/** Read-only summary of connected integrations for automation setup (no tokens or secrets). */
export async function summarizeAvailableConnections(host?: ConnectionsHost): Promise<AvailableConnection[]> {
  if (!host) return []
  const rows: AvailableConnection[] = []

  const [google, slack, beeper, notion, macMessages] = await Promise.all([
    listAccountEmails(host.secrets).catch(() => null),
    host.slack.status().catch(() => null),
    host.beeper.status().catch(() => null),
    host.notion?.status().catch(() => null) ?? Promise.resolve(null),
    host.macMessages?.status().catch(() => null) ?? Promise.resolve(null),
  ])

  if (google !== null) {
    rows.push({
      id: 'google',
      label: 'Google (Gmail & Calendar)',
      connected: google.length > 0,
      detail: google.length > 0 ? `${google.length} account(s) connected` : 'No Google account connected',
    })
  }
  if (slack !== null) {
    const connected = Boolean(slack.installed && 'ok' in slack && slack.ok)
    rows.push({
      id: 'slack',
      label: 'Slack',
      connected,
      detail: connected ? 'Connected' : 'Not connected',
    })
  }
  if (beeper !== null) {
    const connected = Boolean(beeper.connected && !beeper.expired)
    rows.push({
      id: 'beeper',
      label: 'Beeper',
      connected,
      detail: connected ? 'Connected' : beeper.expired ? 'Expired — sign in again' : 'Not connected',
    })
  }
  if (notion !== null) {
    const connected = Boolean(notion.connected && !notion.expired)
    rows.push({
      id: 'notion',
      label: 'Notion',
      connected,
      detail: connected ? 'Connected' : notion.expired ? 'Expired — sign in again' : 'Not connected',
    })
  }
  if (macMessages !== null) {
    const connected = Boolean(macMessages.messages)
    rows.push({
      id: 'mac-messages',
      label: 'Messages (Mac)',
      connected,
      detail: connected ? 'Full Disk Access granted' : 'Not connected',
    })
  }
  return rows
}
