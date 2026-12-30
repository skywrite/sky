import { type ReactNode, useEffect, useState } from 'react'
import './PaymentChrome.css'

export interface PaymentChromeDetail {
  label: string
  value: string
}

export type PaymentChromeStatus = 'pending' | 'authorizing' | 'authorized' | 'declined' | 'error'

export interface PaymentChromeRequest {
  /** Stable identifier for the payment request. */
  id: string
  /** Requesting agent identity. */
  agent: {
    name: string
    src?: string
  }
  /** Formatted requested amount, e.g. "$120.50". */
  amountLabel: string
  /** Optional short cap label shown beneath the hero amount, e.g. "$121 max". */
  ceilingShortLabel?: string
  /** Single-line instrument & cap summary, e.g. "Single-use Privacy card · $121 maximum". */
  instrumentSummary: string
  /** Optional provider chip label, e.g. "Privacy.com". */
  providerLabel?: string
  /** Optional rows revealed when the owner expands Details. */
  details?: PaymentChromeDetail[]
  /** Authorization lifecycle state; defaults to "pending". */
  status?: PaymentChromeStatus
  /** Optional headline override for non-pending states. */
  statusTitle?: string
  /** Optional detail sentence for non-pending states. */
  statusDetail?: string
  /** Inline error text shown when status is "error". */
  errorMessage?: string
}

export interface PaymentChromeQueue {
  /** Zero-based index of the currently shown request. */
  index: number
  /** Total pending payment requests. */
  total: number
  onNext: () => void
  onPrevious?: () => void
}

export interface PaymentChromeProps {
  /** Active payment request. When empty, children render directly without the payment frame. */
  request: PaymentChromeRequest | null | undefined
  /** Optional custom portrait node (for example, Sky's AgentPortrait) replacing the built-in avatar. */
  portrait?: ReactNode
  /** Optional queue pager shown in the sidebar lockup when multiple requests are waiting. */
  queue?: PaymentChromeQueue
  /** Called when the owner clicks Authorize. */
  onAuthorize?: (requestId: string) => void
  /** Called when the owner clicks Decline. */
  onDecline?: (requestId: string) => void
  /** Optional action button shown in settled states (authorized / declined). */
  onDismiss?: (requestId: string) => void
  /** Optional label for the settled dismiss button (defaults to "Done"). */
  dismissLabel?: string
  /** App shell wrapped inside the 6px Sky Mint full-window frame when a request is active. */
  children?: ReactNode
}

function ShieldCheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3 4.5 6.2v5.4c0 5 3.3 8.8 7.5 10.4 4.2-1.6 7.5-5.4 7.5-10.4V6.2L12 3Z" />
      <path d="m9.2 12.2 2 2 3.8-4" />
    </svg>
  )
}

function LockIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x={4} y={11} width={16} height={10} rx={2.5} />
      <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
    </svg>
  )
}

function CardIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x={2.5} y={5} width={19} height={14} rx={2.5} />
      <path d="M2.5 9.5h19" />
      <path d="M6.5 14.5h4" />
    </svg>
  )
}

function ChevronDownIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  )
}

function DefaultAgentAvatar({ name, src }: { name: string; src?: string }) {
  const initial = name.trim()[0]?.toUpperCase() || 'A'
  return (
    <span className="sky-payment-avatar" aria-hidden="true">
      {src ? <img src={src} alt="" /> : <span className="sky-payment-avatar-initials">{initial}</span>}
      <span className="sky-payment-avatar-badge">AGENT</span>
    </span>
  )
}

/**
 * Host-owned payment authorization chrome for Sky.
 *
 * Wraps the entire app shell in a 6px Sky Mint perimeter frame with a top bar aligned over the
 * 276px sidebar (flipping to the bottom on narrow viewports) so agent-rendered chat messages and
 * app iframes cannot imitate Sky's payment confirmation surface.
 */
export function PaymentChrome({ children, ...props }: PaymentChromeProps) {
  const active = Boolean(props.request)
  const bar = active ? <PaymentBar {...props} /> : null
  if (children === undefined) return bar
  // The iframe must retain its browsing context across every request, decision and dismissal.
  return (
    <div className={active ? 'sky-payment-frame' : 'sky-payment-idle'}>
      {bar}
      <div className="sky-payment-content">{children}</div>
    </div>
  )
}

function PaymentBar({
  request,
  portrait,
  queue,
  onAuthorize,
  onDecline,
  onDismiss,
  dismissLabel = 'Done',
}: PaymentChromeProps) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const requestId = request?.id
  const status: PaymentChromeStatus = request?.status ?? 'pending'

  useEffect(() => {
    setDetailsOpen(false)
  }, [requestId, status])

  if (!request) return null

  const showInteractive = status === 'pending' || status === 'error'
  const details = request.details ?? []
  const hasDetails = showInteractive && details.length > 0

  return (
    <section className="sky-payment-bar" data-status={status} role="region" aria-label="Sky Payment Authorization">
      <div className="sky-payment-row">
        <div className="sky-payment-anchor">
          <div className="sky-payment-anchor-top">
            <span className="sky-payment-wordmark">sky</span>
            <span className="sky-payment-seal">
              <ShieldCheckIcon />
              <span>Payment</span>
            </span>
          </div>
          <span className="sky-payment-provenance">Presented by Sky</span>
          {queue && queue.total > 1 && (
            <div className="sky-payment-queue">
              <span>
                {queue.index + 1} of {queue.total} requests
              </span>
              {queue.onPrevious && (
                <button
                  type="button"
                  className="sky-payment-queue-btn"
                  aria-label="Previous payment request"
                  onClick={queue.onPrevious}
                >
                  ‹
                </button>
              )}
              <button
                type="button"
                className="sky-payment-queue-btn"
                aria-label="Next payment request"
                onClick={queue.onNext}
              >
                ›
              </button>
            </div>
          )}
        </div>

        <div className="sky-payment-main">
          {showInteractive ? (
            <>
              <div className="sky-payment-request">
                {portrait ?? <DefaultAgentAvatar name={request.agent.name} src={request.agent.src} />}
                <div className="sky-payment-copy">
                  <h2 className="sky-payment-title">
                    {request.agent.name} is requesting {request.amountLabel}
                  </h2>
                  <div className="sky-payment-sub">
                    {request.providerLabel && (
                      <span className="sky-payment-provider">
                        <CardIcon />
                        <span>{request.providerLabel}</span>
                      </span>
                    )}
                    <span>{request.instrumentSummary}</span>
                    {hasDetails && (
                      <button
                        type="button"
                        className="sky-payment-details-toggle"
                        aria-expanded={detailsOpen}
                        onClick={() => setDetailsOpen((open) => !open)}
                      >
                        <span>Details</span>
                        <ChevronDownIcon />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="sky-payment-actions">
                <div className="sky-payment-hero" aria-hidden="true">
                  <span className="sky-payment-amount">{request.amountLabel}</span>
                  {request.ceilingShortLabel && (
                    <span className="sky-payment-ceiling">{request.ceilingShortLabel}</span>
                  )}
                </div>
                <button
                  type="button"
                  className="sky-payment-btn sky-payment-btn-authorize"
                  disabled={!onAuthorize}
                  onClick={() => onAuthorize?.(request.id)}
                >
                  <LockIcon />
                  <span>Authorize {request.amountLabel}</span>
                </button>
                <button
                  type="button"
                  className="sky-payment-btn sky-payment-btn-decline"
                  disabled={!onDecline}
                  onClick={() => onDecline?.(request.id)}
                >
                  Decline
                </button>
              </div>
            </>
          ) : status === 'authorizing' ? (
            <div className="sky-payment-outcome" role="status">
              <div className="sky-payment-outcome-left">
                <span className="sky-payment-spinner" aria-hidden="true" />
                <div>
                  <div className="sky-payment-outcome-title">
                    {request.statusTitle ?? `Authorizing ${request.amountLabel}…`}
                  </div>
                  <div className="sky-payment-outcome-sub">
                    {request.statusDetail ?? `Sky is issuing ${request.instrumentSummary.toLowerCase()}`}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="sky-payment-outcome" role="status">
              <div className="sky-payment-outcome-left">
                <span
                  className="sky-payment-outcome-icon"
                  data-tone={status === 'declined' ? 'declined' : 'authorized'}
                  aria-hidden="true"
                >
                  {status === 'declined' ? <CloseIcon /> : <CheckIcon />}
                </span>
                <div>
                  <div className="sky-payment-outcome-title">
                    {request.statusTitle ??
                      (status === 'declined'
                        ? `Declined ${request.amountLabel} request from ${request.agent.name}`
                        : `Authorized ${request.amountLabel} for ${request.agent.name}`)}
                  </div>
                  {request.statusDetail && <div className="sky-payment-outcome-sub">{request.statusDetail}</div>}
                </div>
              </div>
              {onDismiss && (
                <button type="button" className="sky-payment-dismiss" onClick={() => onDismiss(request.id)}>
                  {dismissLabel}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {status === 'error' && request.errorMessage && (
        <p className="sky-payment-error" role="alert">
          {request.errorMessage}
        </p>
      )}

      {hasDetails && detailsOpen && (
        <div className="sky-payment-details-tray">
          <dl className="sky-payment-details-grid">
            {details.map((entry) => (
              <div className="sky-payment-detail" key={entry.label}>
                <dt>{entry.label}</dt>
                <dd>{entry.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </section>
  )
}
