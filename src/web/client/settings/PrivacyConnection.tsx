import { Button, PasswordInput } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { PrivacyStatus } from '#lib/money/providers.ts'
import { moneyHref } from '../money/routes.ts'
import { Block, mono, refusalOf, Row, UNREACHABLE } from './settingsBlocks.tsx'
import { ConnectionPage } from './settingsConnectionPage.tsx'
import { API, postJson } from './settingsConnections.tsx'

export function PrivacyConnection({ navigate }: { navigate: (to: string) => void }) {
  const [status, setStatus] = useState<PrivacyStatus | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    try {
      setError('')
      const res = await fetch(`${API}/privacy`)
      if (!res.ok) throw new Error(UNREACHABLE)
      setStatus((await res.json()) as PrivacyStatus)
    } catch (err) {
      setError(err instanceof Error ? err.message : UNREACHABLE)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const saveKey = async () => {
    if (!apiKey.trim()) return setError('Paste your Privacy API key from app.privacy.com/api.')
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await postJson(`${API}/privacy/key`, { key: apiKey.trim() })
      const refusal = await refusalOf(res)
      if (refusal) {
        setError(refusal)
      } else {
        setApiKey('')
        setNotice('Privacy connected and funding sources synced into Money → Payment & Shipping.')
        await load()
      }
    } finally {
      setBusy(false)
    }
  }

  const disconnect = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`${API}/privacy`, { method: 'DELETE' })
      const body = (await res.json().catch(() => null)) as {
        message?: string
        affectedProfiles?: string[]
        openOrders?: number
      } | null
      if (!res.ok) {
        setError(body?.message ?? 'Could not disconnect Privacy.')
      } else {
        const affected = body?.affectedProfiles?.length
          ? ` Affected profiles: ${body.affectedProfiles.join(', ')}.`
          : ''
        setNotice(
          `Privacy disconnected. New spending through Privacy is stopped; existing history is preserved.${affected}`,
        )
        await load()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <ConnectionPage
      name="Privacy"
      gives="Issue single-use USD virtual cards backed by your linked checking account or debit card."
      navigate={navigate}
    >
      {error && (
        <p className="sky-set-warn" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}

      <Block
        head="API Key"
        note="Stored in your OS keychain (privacy/main) and validated with Privacy before saving. Connecting Privacy never grants any agent permission to spend."
      >
        <Row
          label="Status"
          sub={
            status?.connected
              ? `Connected${status.tail ? ` · key ending in ${status.tail}` : ''}`
              : status?.refused
                ? 'API key refused by Privacy'
                : status?.error
                  ? status.error
                  : 'Not connected'
          }
        >
          <span className="sky-set-status" data-tone={status?.connected ? undefined : 'off'}>
            {status?.connected ? 'Connected' : 'Not set'}
          </span>
        </Row>
        <div style={{ padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <PasswordInput
            label="Privacy API key"
            placeholder="Paste key from app.privacy.com/api"
            value={apiKey}
            onChange={(e) => setApiKey(e.currentTarget.value)}
            description="Requires a Privacy plan with Enable API turned on. Privacy enforces whole-dollar card limits in USD."
          />
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Button variant="primary" size="sm" loading={busy} onClick={() => void saveKey()}>
              {status?.connected ? 'Replace key' : 'Verify & connect'}
            </Button>
            {status?.connected && (
              <>
                <Button variant="secondary" size="sm" onClick={() => navigate(moneyHref('methods'))}>
                  Open Payment &amp; Shipping
                </Button>
                <Button variant="danger-quiet" size="sm" loading={busy} onClick={() => void disconnect()}>
                  Disconnect
                </Button>
              </>
            )}
          </div>
        </div>
      </Block>

      {status && status.fundingSources.length > 0 && (
        <Block
          head="Funding Sources"
          note="Each checking or debit source synced into Money → Payment & Shipping can be assigned directly to any agent."
        >
          {status.fundingSources.map((src, idx) => (
            <Row
              key={src.token}
              label={src.accountName}
              sub={`${src.type} · ${src.state}`}
              last={idx === status.fundingSources.length - 1}
            >
              {mono(`•••• ${src.lastFour}`)}
            </Row>
          ))}
        </Block>
      )}
    </ConnectionPage>
  )
}
