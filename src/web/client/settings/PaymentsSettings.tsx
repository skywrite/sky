import { Button, Modal, Select, Switch, TextInput } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type {
  AccountOwner,
  AgentMoneyGrant,
  BillingProfile,
  EffectiveAuthority,
  PrivateDeliveryAddress,
  WalletRecord,
} from '#lib/money/types.ts'
import { agentSettingsHref } from '../agents/routes.ts'
import { AddressSheet } from '../money/AddressSheet.tsx'
import { moneyRequest } from '../money/request.ts'
import { moneyHref } from '../money/routes.ts'
import { Block, Row } from './settingsBlocks.tsx'
import { connectionHref } from './settingsRoutes.ts'

interface PaymentsSettingsData {
  globalPaused: boolean
  globalPausedAt?: string
  wallets: WalletRecord[]
  billingProfiles: BillingProfile[]
  deliveryAddresses: PrivateDeliveryAddress[]
  agentAuthorities: Array<{
    key: string
    name: string
    role: string
    status: string
    grant: AgentMoneyGrant
    authority: EffectiveAuthority
  }>
}

export function PaymentsSettings({ navigate }: { navigate: (to: string) => void }) {
  const [data, setData] = useState<PaymentsSettingsData | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  // Billing Profile modal
  const [billingOpen, setBillingOpen] = useState(false)
  const [bLabel, setBLabel] = useState('Personal Billing')
  const [bOwner, setBOwner] = useState<AccountOwner>('personal')
  const [bEntity, setBEntity] = useState('')
  const [bEmail, setBEmail] = useState('')
  const [bReceiptDest, setBReceiptDest] = useState('Money → Purchases')

  const [contact, setContact] = useState<PrivateDeliveryAddress | null | undefined>(undefined)

  const load = useCallback(async () => {
    try {
      setError('')
      setData(await moneyRequest<PaymentsSettingsData>('/settings'))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load payment settings.')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const toggleGlobalPause = async (paused: boolean) => {
    setBusy(true)
    setError('')
    try {
      await moneyRequest('/settings/pause-all', 'POST', { paused })
      setNotice(
        paused
          ? 'All delegated spending paused. Existing orders continue to reconcile.'
          : 'Delegated spending resumed according to each agent’s grant.',
      )
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not toggle spending pause.')
    } finally {
      setBusy(false)
    }
  }

  const saveBilling = async () => {
    if (!bLabel.trim() || !bEntity.trim() || !bEmail.trim()) {
      return setError('Enter a label, entity name, and billing email.')
    }
    setBusy(true)
    setError('')
    try {
      await moneyRequest('/billing-profiles', 'POST', {
        owner: bOwner,
        label: bLabel.trim(),
        entityName: bEntity.trim(),
        billingEmail: bEmail.trim(),
        receiptDestination: bReceiptDest.trim() || undefined,
      })
      setBillingOpen(false)
      setBEntity('')
      setBEmail('')
      setNotice('Billing profile saved.')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save billing profile.')
    } finally {
      setBusy(false)
    }
  }

  const contactChanged = (message: string) => {
    setNotice(message)
    void load()
  }

  return (
    <>
      {error && (
        <p className="sky-set-warn" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}

      <Block
        head="Emergency & Global Controls"
        note="Pause all delegated spending immediately without deleting grants or losing submitted orders."
      >
        <Row
          label="Pause all delegated spending"
          sub={
            data?.globalPaused
              ? 'Paused — agents cannot reserve budget or submit orders.'
              : 'Active — each agent follows its assigned profile and limits.'
          }
        >
          <Switch
            aria-label="Pause all delegated spending"
            checked={Boolean(data?.globalPaused)}
            disabled={busy || !data}
            onChange={(e) => void toggleGlobalPause(e.currentTarget.checked)}
          />
        </Row>
        <Row
          label="Money workspace"
          sub="Review agent purchases, receipts, payment methods, checkout contacts, and agent rules."
          last
        >
          <Button size="compact-sm" onClick={() => navigate(moneyHref('activity'))}>
            Open Money →
          </Button>
        </Row>
      </Block>

      <Block
        head="Payment Methods"
        note="Connect Privacy.com for single-use US virtual cards backed by your checking account."
      >
        {(data?.wallets ?? []).map((w) => (
          <Row key={w.id} label={w.label} sub={`${w.maskedIdentity} · ${w.connectionStatus}`}>
            <Button size="compact-sm" onClick={() => navigate(moneyHref('methods'))}>
              Inspect
            </Button>
          </Row>
        ))}
        <Row label="Privacy.com" sub="Connect or manage your Privacy API key in Connections.">
          <Button size="compact-sm" onClick={() => navigate(connectionHref('privacy'))}>
            Manage Privacy
          </Button>
        </Row>
        <Row
          label="Manage payment methods and checkout contacts"
          sub="Configure Privacy.com funding sources and checkout contacts in Money → Payment & Shipping."
          last
        >
          <Button size="compact-sm" onClick={() => navigate(moneyHref('methods'))}>
            Open Payment &amp; Shipping
          </Button>
        </Row>
      </Block>

      <Block head="Billing Profiles" note="Choose who is billed, where invoices go, and where receipts are kept.">
        {(data?.billingProfiles ?? []).map((b) => (
          <Row
            key={b.id}
            label={b.label}
            sub={`${b.entityName} · ${b.billingEmail}${b.receiptDestination ? ` · Receipts: ${b.receiptDestination}` : ''}`}
          >
            <Button
              size="compact-sm"
              variant="danger-quiet"
              loading={busy}
              onClick={async () => {
                setBusy(true)
                await moneyRequest(`/billing-profiles/${encodeURIComponent(b.id)}`, 'DELETE')
                setBusy(false)
                await load()
              }}
            >
              Remove
            </Button>
          </Row>
        ))}
        <Row label="Add a billing profile" sub="Keep Personal and Business billing details separate." last>
          <Button size="compact-sm" onClick={() => setBillingOpen(true)}>
            Add billing profile
          </Button>
        </Row>
      </Block>

      <Block
        head="Checkout Contacts"
        note="Saved in Money. Choose which contact each agent can use under Money → Agents."
      >
        {(data?.deliveryAddresses ?? []).map((a) => (
          <Row
            key={a.id}
            label={`${a.personName} · ${a.label}`}
            sub={[a.email, a.phone, a.line1, a.locality].filter(Boolean).join(' · ')}
          >
            <Button size="compact-sm" onClick={() => setContact(a)}>
              {a.email ? 'Edit contact' : 'Add email'}
            </Button>
          </Row>
        ))}
        <Row label="Add a checkout contact" sub="Save a name, email, phone and shipping address together." last>
          <Button size="compact-sm" onClick={() => setContact(null)}>
            Add contact
          </Button>
        </Row>
      </Block>

      <Block
        head="Spending Permissions"
        note="Every agent starts at Off. Connecting a payment method never grants an agent access automatically."
      >
        {(data?.agentAuthorities ?? []).length === 0 ? (
          <Row label="No agents configured" sub="Create an agent in Agents to configure its purchasing authority." last>
            <Button size="compact-sm" onClick={() => navigate('/agents')}>
              Open Agents
            </Button>
          </Row>
        ) : (
          (data?.agentAuthorities ?? []).map((item, idx, arr) => (
            <Row key={item.key} label={item.name} sub={item.authority.limitingRule} last={idx === arr.length - 1}>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button size="compact-sm" onClick={() => navigate(moneyHref('agents', item.key))}>
                  Rules
                </Button>
                <Button
                  size="compact-sm"
                  variant="primary"
                  onClick={() => navigate(agentSettingsHref(item.key, 'purchasing'))}
                >
                  Permissions
                </Button>
              </div>
            </Row>
          ))
        )}
      </Block>

      <Modal opened={billingOpen} onClose={() => setBillingOpen(false)} title="Add billing profile" centered>
        <div className="sky-money-form">
          <div className="sky-money-form-row">
            <TextInput
              label="Profile label"
              value={bLabel}
              onChange={(e) => setBLabel(e.currentTarget.value)}
              required
            />
            <Select
              label="Owner"
              value={bOwner}
              onChange={(v) => setBOwner((v as AccountOwner) || 'personal')}
              data={[
                { value: 'personal', label: 'Personal' },
                { value: 'business', label: 'Business' },
              ]}
            />
          </div>
          <TextInput
            label="Person or organization name"
            placeholder="Atlas Studio LLC"
            value={bEntity}
            onChange={(e) => setBEntity(e.currentTarget.value)}
            required
          />
          <TextInput
            label="Billing email"
            placeholder="billing@example.com"
            value={bEmail}
            onChange={(e) => setBEmail(e.currentTarget.value)}
            required
          />
          <TextInput
            label="Receipt destination"
            value={bReceiptDest}
            onChange={(e) => setBReceiptDest(e.currentTarget.value)}
          />
          <div className="sky-dialog-actions">
            <Button variant="secondary" onClick={() => setBillingOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void saveBilling()}>
              Save billing profile
            </Button>
          </div>
        </div>
      </Modal>

      <AddressSheet
        opened={contact !== undefined}
        editing={contact ?? null}
        onClose={() => setContact(undefined)}
        onSaved={() => contactChanged('Checkout contact saved.')}
        onDeleted={() => contactChanged('Checkout contact removed.')}
      />
    </>
  )
}
