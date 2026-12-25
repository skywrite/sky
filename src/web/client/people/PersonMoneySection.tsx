import { Button, Modal, TextInput } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { CommitmentRecord, MinorAmount, PrivateDeliveryAddress } from '#lib/money/types.ts'
import { formatMoney } from '../money/format.ts'
import { moneyRequest, useHideAmounts } from '../money/request.ts'
import { moneyHref } from '../money/routes.ts'
import { inPlace } from '../shell/inPlace.ts'

interface PersonMoneyData {
  addresses: PrivateDeliveryAddress[]
  gifts: Array<{
    id: string
    product: string
    seller: string
    totalMinor: number
    currency: string
    state: string
    href: string
  }>
  payments: Array<{
    id: string
    direction: string
    role: string
    purpose: string
    amount: MinorAmount
    receivedMinor: number
    status: string
    href: string
  }>
  loans: Array<{
    id: string
    name: string
    lentAt: string
    expectedReturn?: string
    href: string
  }>
  openCommitments: CommitmentRecord[]
}

/** Private delivery addresses + scoped Money summary on a Person profile (stored in owner-only storage, never in markdown). */
export function PersonMoneySection({
  personSlug,
  personName,
  navigate,
}: {
  personSlug: string
  personName: string
  navigate: (to: string) => void
}) {
  const [data, setData] = useState<PersonMoneyData | null>(null)
  const [hideAmounts] = useHideAmounts()
  const [addOpen, setAddOpen] = useState(false)
  const [label, setLabel] = useState('Home')
  const [recipientLine, setRecipientLine] = useState(personName)
  const [line1, setLine1] = useState('')
  const [line2, setLine2] = useState('')
  const [locality, setLocality] = useState('')
  const [region, setRegion] = useState('')
  const [postalCode, setPostalCode] = useState('')
  const [country, setCountry] = useState('United States')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      setData(await moneyRequest<PersonMoneyData>(`/person/${encodeURIComponent(personSlug)}`))
    } catch {
      /* Owner-only endpoint; hide silently when unavailable. */
    }
  }, [personSlug])

  useEffect(() => {
    void load()
  }, [load])

  const saveAddress = async () => {
    if (!line1.trim() || !locality.trim() || !postalCode.trim()) {
      return setError('Enter street address, city, and postal code.')
    }
    setBusy(true)
    setError('')
    try {
      await moneyRequest('/addresses', 'POST', {
        personSlug,
        personName,
        label: label.trim() || 'Home',
        recipientLine: recipientLine.trim() || personName,
        line1: line1.trim(),
        line2: line2.trim() || undefined,
        locality: locality.trim(),
        region: region.trim() || undefined,
        postalCode: postalCode.trim(),
        country: country.trim() || 'United States',
      })
      setAddOpen(false)
      setLine1('')
      setLine2('')
      setLocality('')
      setRegion('')
      setPostalCode('')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save address.')
    } finally {
      setBusy(false)
    }
  }

  const removeAddress = async (id: string) => {
    setBusy(true)
    try {
      await moneyRequest(`/addresses/${encodeURIComponent(id)}`, 'DELETE')
      await load()
    } finally {
      setBusy(false)
    }
  }

  if (!data) return null

  return (
    <section aria-label="Delivery Addresses and Money">
      <div
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
      >
        <h2>Delivery Addresses &amp; Money</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button size="compact-sm" variant="secondary" onClick={() => setAddOpen(true)}>
            Add delivery address
          </Button>
          <Button size="compact-sm" variant="secondary" onClick={() => navigate(moneyHref('activity'))}>
            Open in Money →
          </Button>
        </div>
      </div>

      {data.addresses.length > 0 && (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {data.addresses.map((addr) => (
            <div
              key={addr.id}
              style={{
                padding: '10px 14px',
                borderRadius: 12,
                border: '1px solid var(--sky-border-soft)',
                background: 'var(--sky-side)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 12,
              }}
            >
              <div>
                <strong>
                  {personName} → {addr.label}
                </strong>{' '}
                <span style={{ fontSize: 13, color: 'var(--sky-dim)' }}>· Private (owner-only)</span>
                <div style={{ fontSize: 14, color: 'var(--sky-text-2)', marginTop: 2 }}>
                  {addr.line1}
                  {addr.line2 ? `, ${addr.line2}` : ''}, {addr.locality}
                  {addr.region ? `, ${addr.region}` : ''} {addr.postalCode}
                </div>
              </div>
              <Button
                size="compact-xs"
                variant="danger-quiet"
                loading={busy}
                onClick={() => void removeAddress(addr.id)}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}

      {(data.gifts.length > 0 || data.payments.length > 0 || data.loans.length > 0) && (
        <ul className="sky-people-activity" style={{ marginTop: 12 }}>
          {data.gifts.map((gift) => (
            <li key={gift.id}>
              <a href={gift.href} onClick={(e) => inPlace(e, () => navigate(gift.href))}>
                Gift delivered: {gift.product} ({gift.seller})
              </a>
              <span>
                {formatMoney({ currency: gift.currency, minor: gift.totalMinor }, { hide: hideAmounts })} · Not owed
              </span>
            </li>
          ))}
          {data.payments.map((p) => (
            <li key={p.id}>
              <a href={p.href} onClick={(e) => inPlace(e, () => navigate(p.href))}>
                {p.role}: {p.purpose}
              </a>
              <span>
                {formatMoney(p.amount, { hide: hideAmounts })} · {p.status.replace('_', ' ')}
              </span>
            </li>
          ))}
          {data.loans.map((loan) => (
            <li key={loan.id}>
              <a href={loan.href} onClick={(e) => inPlace(e, () => navigate(loan.href))}>
                Borrowed item: {loan.name}
              </a>
              <span>{loan.expectedReturn ? `Due back ${loan.expectedReturn}` : `Lent ${loan.lentAt}`}</span>
            </li>
          ))}
        </ul>
      )}

      <Modal opened={addOpen} onClose={() => setAddOpen(false)} title={`Delivery address · ${personName}`} centered>
        <div className="sky-money-form">
          <p className="sky-money-row-sub">
            Kept in protected owner storage outside the notebook Markdown so agents, search, and shared collections
            cannot read this postal address.
          </p>
          {error && <div className="sky-money-error">{error}</div>}
          <div className="sky-money-form-row">
            <TextInput
              label="Label"
              placeholder="Home"
              value={label}
              onChange={(e) => setLabel(e.currentTarget.value)}
              required
            />
            <TextInput
              label="Mailing label name"
              value={recipientLine}
              onChange={(e) => setRecipientLine(e.currentTarget.value)}
            />
          </div>
          <TextInput label="Street address" value={line1} onChange={(e) => setLine1(e.currentTarget.value)} required />
          <TextInput label="Unit / suite (optional)" value={line2} onChange={(e) => setLine2(e.currentTarget.value)} />
          <div className="sky-money-form-row">
            <TextInput
              label="City / locality"
              value={locality}
              onChange={(e) => setLocality(e.currentTarget.value)}
              required
            />
            <TextInput label="State / region" value={region} onChange={(e) => setRegion(e.currentTarget.value)} />
          </div>
          <div className="sky-money-form-row">
            <TextInput
              label="Postal code"
              value={postalCode}
              onChange={(e) => setPostalCode(e.currentTarget.value)}
              required
            />
            <TextInput label="Country" value={country} onChange={(e) => setCountry(e.currentTarget.value)} />
          </div>
          <div className="sky-dialog-actions">
            <Button variant="secondary" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void saveAddress()}>
              Save privately
            </Button>
          </div>
        </div>
      </Modal>
    </section>
  )
}
