import { Button, Modal } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import { checkoutEmailSchema, type PrivateDeliveryAddress } from '#lib/money/types.ts'
import { moneyRequest } from './request.ts'
import './MoneyMain.css'

export function AddressSheet({
  opened,
  editing,
  onClose,
  onSaved,
  onDeleted,
}: {
  opened: boolean
  editing: PrivateDeliveryAddress | null
  onClose: () => void
  onSaved: (address: PrivateDeliveryAddress) => void
  onDeleted?: (address: PrivateDeliveryAddress) => void
}) {
  const [personName, setPersonName] = useState('')
  const [label, setLabel] = useState('Home')
  const [line1, setLine1] = useState('')
  const [line2, setLine2] = useState('')
  const [locality, setLocality] = useState('')
  const [region, setRegion] = useState('')
  const [postalCode, setPostalCode] = useState('')
  const [country, setCountry] = useState('United States')
  const [email, setEmail] = useState('')
  const emailField = useRef<HTMLInputElement>(null)
  const [invalidEmail, setInvalidEmail] = useState(false)
  const [phone, setPhone] = useState('')
  const [deliveryNotes, setDeliveryNotes] = useState('')
  const [preferred, setPreferred] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!opened) return
    if (editing) {
      setPersonName(editing.recipientLine || editing.personName)
      setLabel(editing.label)
      setLine1(editing.line1)
      setLine2(editing.line2 ?? '')
      setLocality(editing.locality)
      setRegion(editing.region ?? '')
      setPostalCode(editing.postalCode)
      setCountry(editing.country)
      setEmail(editing.email ?? '')
      setPhone(editing.phone ?? '')
      setDeliveryNotes(editing.deliveryNotes ?? '')
      setPreferred(editing.preferred)
    } else {
      setPersonName('')
      setLabel('Home')
      setLine1('')
      setLine2('')
      setLocality('')
      setRegion('')
      setPostalCode('')
      setCountry('United States')
      setEmail('')
      setPhone('')
      setDeliveryNotes('')
      setPreferred(true)
    }
    setError(null)
    setInvalidEmail(false)
    setBusy(false)
  }, [opened, editing])

  const submit = async () => {
    if (!personName.trim() || !label.trim() || !line1.trim() || !locality.trim() || !postalCode.trim()) {
      setError('Fill in recipient name, label, street address, city, and postal code.')
      return
    }
    const checkoutEmail = checkoutEmailSchema.safeParse(email)
    if (!checkoutEmail.success) {
      setError(null)
      setInvalidEmail(true)
      emailField.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    try {
      const saved = await moneyRequest<PrivateDeliveryAddress>('/addresses', 'POST', {
        ...(editing ? { id: editing.id } : {}),
        personName: personName.trim(),
        label: label.trim(),
        recipientLine: personName.trim(),
        line1: line1.trim(),
        line2: line2.trim() || undefined,
        locality: locality.trim(),
        region: region.trim() || undefined,
        postalCode: postalCode.trim(),
        country: country.trim() || 'United States',
        email: checkoutEmail.data,
        phone: phone.trim() || undefined,
        deliveryNotes: deliveryNotes.trim() || undefined,
        preferred,
      })
      onSaved(saved)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save checkout contact.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!editing) return
    setBusy(true)
    setError(null)
    try {
      await moneyRequest(`/addresses/${encodeURIComponent(editing.id)}`, 'DELETE')
      onDeleted?.(editing)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove checkout contact.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={editing ? 'Edit checkout contact' : 'Add checkout contact'}
      centered
      size={540}
      zIndex={260}
    >
      <div className="sky-m-sheet-body">
        <p style={{ color: 'var(--sky-dim)', fontSize: 15, marginTop: -8 }}>
          Saved in Money. An agent you assign can use this name, email, phone and address at checkout before you approve
          payment.
        </p>

        {error && (
          <div className="sky-m-error" style={{ marginTop: 0 }} role="alert">
            {error}
          </div>
        )}

        <div className="sky-m-form-grid sky-m-form-grid-2" style={{ marginTop: 0 }}>
          <div className="sky-m-field">
            <label htmlFor="addr-recipient">Recipient name</label>
            <input
              id="addr-recipient"
              placeholder="Jane Doe"
              value={personName}
              onChange={(e) => setPersonName(e.target.value)}
            />
          </div>
          <div className="sky-m-field">
            <label htmlFor="addr-label">Label</label>
            <input
              id="addr-label"
              placeholder="Home, Work, Studio…"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
        </div>

        <div className="sky-m-field">
          <label htmlFor="addr-email">Checkout email (optional)</label>
          <input
            id="addr-email"
            ref={emailField}
            type="email"
            data-autofocus={editing && !editing.email ? true : undefined}
            aria-invalid={invalidEmail}
            aria-describedby="addr-email-help"
            autoComplete="shipping email"
            placeholder="jane@example.com"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value)
              setInvalidEmail(false)
            }}
          />
          {invalidEmail ? (
            <small id="addr-email-help" role="alert" style={{ color: 'var(--sky-action-danger)' }}>
              Enter a valid checkout email or leave it blank.
            </small>
          ) : (
            <small id="addr-email-help">Stores use this for receipts and order updates.</small>
          )}
        </div>

        <div className="sky-m-field">
          <label htmlFor="addr-line1">Street address</label>
          <input id="addr-line1" placeholder="123 Maple St" value={line1} onChange={(e) => setLine1(e.target.value)} />
        </div>

        <div className="sky-m-field">
          <label htmlFor="addr-line2">Apt, suite, or unit (optional)</label>
          <input id="addr-line2" placeholder="Apt 4B" value={line2} onChange={(e) => setLine2(e.target.value)} />
        </div>

        <div className="sky-m-form-grid" style={{ marginTop: 0 }}>
          <div className="sky-m-field">
            <label htmlFor="addr-city">City</label>
            <input id="addr-city" placeholder="Austin" value={locality} onChange={(e) => setLocality(e.target.value)} />
          </div>
          <div className="sky-m-field">
            <label htmlFor="addr-region">State / Region</label>
            <input id="addr-region" placeholder="TX" value={region} onChange={(e) => setRegion(e.target.value)} />
          </div>
          <div className="sky-m-field">
            <label htmlFor="addr-postal">Postal code</label>
            <input
              id="addr-postal"
              placeholder="78701"
              value={postalCode}
              onChange={(e) => setPostalCode(e.target.value)}
            />
          </div>
        </div>

        <div className="sky-m-form-grid sky-m-form-grid-2" style={{ marginTop: 0 }}>
          <div className="sky-m-field">
            <label htmlFor="addr-country">Country</label>
            <input id="addr-country" value={country} onChange={(e) => setCountry(e.target.value)} />
          </div>
          <div className="sky-m-field">
            <label htmlFor="addr-phone">Phone for delivery (optional)</label>
            <input
              id="addr-phone"
              type="tel"
              autoComplete="shipping tel"
              placeholder="+1 555-0100"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
        </div>

        <div className="sky-m-field">
          <label htmlFor="addr-notes">Delivery instructions (optional)</label>
          <input
            id="addr-notes"
            placeholder="Leave by side porch"
            value={deliveryNotes}
            onChange={(e) => setDeliveryNotes(e.target.value)}
          />
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 15, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={preferred}
            onChange={(e) => setPreferred(e.target.checked)}
            style={{ width: 17, height: 17 }}
          />
          <span>Set as preferred checkout contact</span>
        </label>

        <div
          className="sky-m-sheet-actions"
          style={{ justifyContent: editing ? 'space-between' : 'flex-end', alignItems: 'center', flexWrap: 'wrap' }}
        >
          {editing && (
            <Button variant="danger-quiet" size="compact-sm" disabled={busy} onClick={() => void remove()}>
              Remove contact
            </Button>
          )}
          <div style={{ display: 'flex', gap: 10 }}>
            <Button variant="primary-quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void submit()}>
              Save contact
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
