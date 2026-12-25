import { Button, Modal } from '@mantine/core'
import { useState } from 'react'
import { moneyRequest } from './request.ts'

export function ConnectMethodSheet({
  opened,
  connected,
  onClose,
  onConnected,
}: {
  opened: boolean
  connected: boolean
  onClose: () => void
  onConnected: (message: string) => void
}) {
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const syncPrivacy = async () => {
    setSyncing(true)
    setError(null)
    try {
      await moneyRequest('/wallets/sync-privacy', { method: 'POST' })
      onConnected('Synced Privacy.com funding sources.')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sync Privacy.com funding sources.')
    } finally {
      setSyncing(false)
    }
  }

  const connectPrivacy = async () => {
    if (!apiKey.trim()) {
      setError('Paste your Privacy.com API key first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await moneyRequest<{ ok: true; fundingSources: Array<{ accountName: string }> }>(
        '/privacy/key',
        'POST',
        {
          apiKey: apiKey.trim(),
        },
      )
      setApiKey('')
      onConnected(
        `Connected Privacy.com (${res.fundingSources.length} funding ${res.fundingSources.length === 1 ? 'source' : 'sources'} synced).`,
      )
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify Privacy.com API key.')
    } finally {
      setBusy(false)
    }
  }

  const disconnectPrivacy = async () => {
    setBusy(true)
    setError(null)
    try {
      await moneyRequest('/privacy', 'DELETE')
      onConnected('Disconnected Privacy.com.')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disconnect Privacy.com.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={connected ? 'Manage Privacy.com' : 'Connect Privacy.com'}
      centered
      size={500}
    >
      <div className="sky-m-sheet-body">
        <p style={{ color: 'var(--sky-dim)', fontSize: 15, marginTop: -8 }}>
          {connected
            ? 'Privacy.com is connected in macOS Keychain. Sync funding sources, replace your key, or disconnect.'
            : 'Your API key is stored in macOS Keychain — never in your notebook or agent workspaces.'}
        </p>

        {error && (
          <div className="sky-m-error" style={{ marginTop: 0 }} role="alert">
            {error}
          </div>
        )}

        {connected && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              padding: '12px 14px',
              borderRadius: 10,
              background: 'var(--sky-surface-soft)',
            }}
          >
            <div>
              <div style={{ fontSize: 14.5, fontWeight: 560 }}>Funding sources</div>
              <div style={{ fontSize: 13.5, color: 'var(--sky-dim)' }}>
                Refresh checking and debit accounts linked to Privacy.com.
              </div>
            </div>
            <Button
              variant="secondary"
              size="compact-sm"
              loading={syncing}
              disabled={busy}
              onClick={() => void syncPrivacy()}
            >
              Sync now
            </Button>
          </div>
        )}

        <div className="sky-m-field">
          <label htmlFor="cm-privacy-key">{connected ? 'Replace Privacy.com API key' : 'Privacy.com API key'}</label>
          <input
            id="cm-privacy-key"
            type="password"
            placeholder="Paste API key from app.privacy.com/api"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <small>
            Sky verifies the key against Privacy.com, syncs your linked checking and debit funding accounts, and issues
            single-use virtual cards per order.
          </small>
        </div>

        <div
          className="sky-m-sheet-actions"
          style={{ justifyContent: connected ? 'space-between' : 'flex-end', alignItems: 'center' }}
        >
          {connected && (
            <Button
              variant="danger-quiet"
              size="compact-sm"
              disabled={busy || syncing}
              onClick={() => void disconnectPrivacy()}
            >
              Disconnect
            </Button>
          )}
          <div style={{ display: 'flex', gap: 10 }}>
            <Button variant="primary-quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} disabled={syncing} onClick={() => void connectPrivacy()}>
              {connected ? 'Replace key' : 'Verify & connect'}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
