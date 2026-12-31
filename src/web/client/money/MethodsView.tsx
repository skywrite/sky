import type { PrivateDeliveryAddress } from '#lib/money/types.ts'
import { formatMoney } from './format.ts'
import { ChevronIcon, MapPinIcon, WalletIcon } from './MoneyIcons.tsx'
import type { MoneyWorkspace } from './types.ts'

export function MethodsView({
  workspace,
  hideAmounts,
  onOpenConnect,
  onOpenAddress,
}: {
  workspace: MoneyWorkspace
  hideAmounts: boolean
  onOpenConnect: () => void
  onOpenAddress: (editing: PrivateDeliveryAddress | null) => void
}) {
  const connectedWallets = workspace.wallets.filter((w) => w.connectionStatus === 'connected')
  const addrCount = workspace.deliveryAddresses.length

  return (
    <>
      <p className="sky-m-glance">
        {workspace.privacyConnected || connectedWallets.length > 0 ? (
          <>
            <strong>
              {connectedWallets.length > 0
                ? `${connectedWallets.length} payment ${connectedWallets.length === 1 ? 'method' : 'methods'}`
                : 'Privacy.com'}
            </strong>{' '}
            connected
            {addrCount > 0 ? (
              <>
                {' '}
                ·{' '}
                <strong>
                  {addrCount} checkout {addrCount === 1 ? 'contact' : 'contacts'}
                </strong>{' '}
                saved.
              </>
            ) : (
              <> · add a checkout contact for deliveries.</>
            )}
          </>
        ) : (
          <>
            Connect <strong>Privacy.com</strong> and save a checkout contact, then enable agents under{' '}
            <strong>Agents</strong>.
          </>
        )}
      </p>

      <section className="sky-m-section" style={{ marginTop: 32 }}>
        <div className="sky-m-section-head">
          <span className="sky-m-section-label">Payment Methods</span>
          {!workspace.privacyConnected && (
            <button type="button" className="sky-m-link" onClick={onOpenConnect}>
              + Connect Privacy.com
            </button>
          )}
        </div>

        {workspace.wallets.length > 0 ? (
          <div className="sky-m-list">
            {workspace.wallets.map((w) => {
              const primaryBal = w.balances[0]
              const isPrivacy = w.provider === 'privacy'
              const statusLabel =
                w.connectionStatus === 'connected'
                  ? 'Connected'
                  : w.connectionStatus === 'disconnected'
                    ? 'Disconnected'
                    : 'Needs attention'
              const tone =
                w.connectionStatus === 'connected'
                  ? 'green'
                  : w.connectionStatus === 'disconnected'
                    ? 'danger'
                    : undefined
              return (
                <div
                  key={w.id}
                  className={isPrivacy ? 'sky-m-row' : 'sky-m-row sky-m-row-no-chevron'}
                  data-clickable={isPrivacy ? 'true' : undefined}
                  role={isPrivacy ? 'button' : undefined}
                  tabIndex={isPrivacy ? 0 : undefined}
                  onClick={isPrivacy ? onOpenConnect : undefined}
                  onKeyDown={
                    isPrivacy
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            onOpenConnect()
                          }
                        }
                      : undefined
                  }
                >
                  <span className="sky-m-row-icon" data-tone="mint">
                    <WalletIcon />
                  </span>
                  <div className="sky-m-row-copy">
                    <div className="sky-m-row-title">{w.label}</div>
                    <div className="sky-m-row-sub">
                      {w.maskedIdentity}
                      {w.restrictions ? ` · ${w.restrictions}` : ''}
                    </div>
                  </div>
                  <div className="sky-m-row-val">
                    <span className="sky-m-amount">
                      {primaryBal
                        ? formatMoney(primaryBal.amount.minor, primaryBal.amount.currency, { hide: hideAmounts })
                        : 'Single-use cards'}
                    </span>
                    <span className="sky-m-status" data-tone={tone}>
                      {statusLabel}
                    </span>
                  </div>
                  {isPrivacy && <ChevronIcon />}
                </div>
              )
            })}
          </div>
        ) : workspace.privacyConnected ? (
          <div className="sky-m-list">
            <div
              className="sky-m-row"
              data-clickable="true"
              role="button"
              tabIndex={0}
              onClick={onOpenConnect}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onOpenConnect()
                }
              }}
            >
              <span className="sky-m-row-icon" data-tone="mint">
                <WalletIcon />
              </span>
              <div className="sky-m-row-copy">
                <div className="sky-m-row-title">Privacy.com</div>
                <div className="sky-m-row-sub">Connected via Keychain · Click to sync funding sources or manage</div>
              </div>
              <div className="sky-m-row-val">
                <span className="sky-m-amount">Single-use cards</span>
                <span className="sky-m-status" data-tone="green">
                  Connected
                </span>
              </div>
              <ChevronIcon />
            </div>
          </div>
        ) : (
          <p style={{ padding: '24px 0', color: 'var(--sky-dim)', fontSize: 15.5 }}>
            No payment methods connected yet. Connect <strong>Privacy.com</strong> to issue single-use virtual cards
            from your checking account.
          </p>
        )}
      </section>

      <section className="sky-m-section">
        <div className="sky-m-section-head">
          <span className="sky-m-section-label">Checkout Contacts</span>
          <button type="button" className="sky-m-link" onClick={() => onOpenAddress(null)}>
            + Add contact
          </button>
        </div>

        {workspace.deliveryAddresses.length > 0 ? (
          <div className="sky-m-list">
            {workspace.deliveryAddresses.map((addr) => {
              const cityStateZip = [addr.locality, [addr.region, addr.postalCode].filter(Boolean).join(' ')]
                .filter(Boolean)
                .join(', ')
              const streetLine = [addr.line1, addr.line2, cityStateZip].filter(Boolean).join(', ')
              return (
                <div
                  key={addr.id}
                  className="sky-m-row"
                  data-clickable="true"
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenAddress(addr)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onOpenAddress(addr)
                    }
                  }}
                >
                  <span className="sky-m-row-icon" data-tone="blue">
                    <MapPinIcon />
                  </span>
                  <div className="sky-m-row-copy">
                    <div className="sky-m-row-title">
                      <span>
                        {addr.personName} · {addr.label}
                      </span>
                      {addr.preferred && <span className="sky-m-subtle-tag">· Preferred</span>}
                    </div>
                    {(addr.email || addr.phone) && (
                      <div className="sky-m-row-sub" style={{ overflowWrap: 'anywhere' }}>
                        {[addr.email, addr.phone].filter(Boolean).join(' · ')}
                      </div>
                    )}
                    <div className="sky-m-row-sub">
                      {streetLine}
                      {addr.country && addr.country !== 'United States' ? ` · ${addr.country}` : ''}
                    </div>
                  </div>
                  <div className="sky-m-row-val">
                    <span className="sky-m-status">{addr.email ? 'Edit' : 'Add email'}</span>
                  </div>
                  <ChevronIcon />
                </div>
              )
            })}
          </div>
        ) : (
          <p style={{ padding: '24px 0', color: 'var(--sky-dim)', fontSize: 15.5 }}>
            Add a name, email, phone and shipping address here, then choose which agents can use the contact under
            Agents.
          </p>
        )}
      </section>
    </>
  )
}
