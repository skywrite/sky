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
import { moneyRequest } from '../money/request.ts'
import { moneyHref } from '../money/routes.ts'
import { inPlace } from '../shell/inPlace.ts'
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

  // Private Delivery Address modal
  const [addrOpen, setAddrOpen] = useState(false)
  const [aPersonName, setAPersonName] = useState('')
  const [aPersonSlug, setAPersonSlug] = useState('')
  const [aLabel, setALabel] = useState('Home')
  const [aRecipientLine, setARecipientLine] = useState('')
  const [aLine1, setALine1] = useState('')
  const [aLine2, setALine2] = useState('')
  const [aLocality, setALocality] = useState('')
  const [aRegion, setARegion] = useState('')
  const [aPostalCode, setAPostalCode] = useState('')
  const [aCountry, setACountry] = useState('United States')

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

  const saveAddress = async () => {
    if (!aPersonName.trim() || !aLine1.trim() || !aLocality.trim() || !aPostalCode.trim()) {
      return setError('Enter recipient name, street address, city, and postal code.')
    }
    const slug =
      aPersonSlug.trim() ||
      aPersonName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
    setBusy(true)
    setError('')
    try {
      await moneyRequest('/addresses', 'POST', {
        personSlug: slug,
        personName: aPersonName.trim(),
        label: aLabel.trim() || 'Home',
        recipientLine: aRecipientLine.trim() || aPersonName.trim(),
        line1: aLine1.trim(),
        line2: aLine2.trim() || undefined,
        locality: aLocality.trim(),
        region: aRegion.trim() || undefined,
        postalCode: aPostalCode.trim(),
        country: aCountry.trim() || 'United States',
      })
      setAddrOpen(false)
      setAPersonName('')
      setAPersonSlug('')
      setARecipientLine('')
      setALine1('')
      setALine2('')
      setALocality('')
      setARegion('')
      setAPostalCode('')
      setNotice(
        'Private delivery address saved in owner-only storage (kept out of notebook markdown and agent context).',
      )
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save delivery address.')
    } finally {
      setBusy(false)
    }
  }

  const deleteAddress = async (id: string) => {
    setBusy(true)
    setError('')
    try {
      await moneyRequest(`/addresses/${encodeURIComponent(id)}`, 'DELETE')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete delivery address.')
    } finally {
      setBusy(false)
    }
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
          sub="Review agent purchases, receipts, payment methods, shipping addresses, and agent rules."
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
          label="Manage payment methods & shipping addresses"
          sub="Configure Privacy.com funding sources and private shipping addresses in Money → Payment & Shipping."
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
        head="Delivery Addresses"
        note="Stored privately in owner-only storage and linked to People by slug. Street addresses never appear in shared markdown, search, or agent context."
      >
        {(data?.deliveryAddresses ?? []).map((a) => (
          <Row
            key={a.id}
            label={`${a.personName} → ${a.label}`}
            sub={`${a.line1}, ${a.locality}${a.region ? `, ${a.region}` : ''} ${a.postalCode} · rev ${a.revision}`}
          >
            <div style={{ display: 'flex', gap: 8 }}>
              <a
                href={`/people/${encodeURIComponent(a.personSlug)}`}
                onClick={(e) => inPlace(e, () => navigate(`/people/${encodeURIComponent(a.personSlug)}`))}
                style={{ alignSelf: 'center', fontSize: 14 }}
              >
                Person
              </a>
              <Button size="compact-sm" variant="danger-quiet" loading={busy} onClick={() => void deleteAddress(a.id)}>
                Remove
              </Button>
            </div>
          </Row>
        ))}
        <Row label="Add a delivery address" sub="Label as Home, Work, or custom for any recipient in People." last>
          <Button size="compact-sm" onClick={() => setAddrOpen(true)}>
            Add address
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

      <Modal
        opened={addrOpen}
        onClose={() => setAddrOpen(false)}
        title="Add private delivery address"
        size="lg"
        centered
      >
        <div className="sky-money-form">
          <div className="sky-money-form-row">
            <TextInput
              label="Recipient name (People)"
              placeholder="Jane Doe"
              value={aPersonName}
              onChange={(e) => setAPersonName(e.currentTarget.value)}
              required
            />
            <TextInput
              label="Address label"
              placeholder="Home"
              value={aLabel}
              onChange={(e) => setALabel(e.currentTarget.value)}
              required
            />
          </div>
          <TextInput
            label="Name on mailing label (optional)"
            placeholder="Defaults to recipient name"
            value={aRecipientLine}
            onChange={(e) => setARecipientLine(e.currentTarget.value)}
          />
          <TextInput
            label="Street address"
            placeholder="123 Main Street"
            value={aLine1}
            onChange={(e) => setALine1(e.currentTarget.value)}
            required
          />
          <TextInput
            label="Apartment, suite, or unit (optional)"
            value={aLine2}
            onChange={(e) => setALine2(e.currentTarget.value)}
          />
          <div className="sky-money-form-row">
            <TextInput
              label="City / locality"
              placeholder="Austin"
              value={aLocality}
              onChange={(e) => setALocality(e.currentTarget.value)}
              required
            />
            <TextInput
              label="State / region"
              placeholder="TX"
              value={aRegion}
              onChange={(e) => setARegion(e.currentTarget.value)}
            />
          </div>
          <div className="sky-money-form-row">
            <TextInput
              label="Postal code"
              placeholder="78701"
              value={aPostalCode}
              onChange={(e) => setAPostalCode(e.currentTarget.value)}
              required
            />
            <TextInput label="Country" value={aCountry} onChange={(e) => setACountry(e.currentTarget.value)} />
          </div>
          <div className="sky-dialog-actions">
            <Button variant="secondary" onClick={() => setAddrOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void saveAddress()}>
              Save privately
            </Button>
          </div>
        </div>
      </Modal>
    </>
  )
}
