// A retryable rejection confirms the operation never started. An unknown outcome
// requires reconciliation, even when the cause appears to be a transport failure.
type Rule =
  | 'invalid_request'
  | 'request_size'
  | 'busy'
  | 'rate_limit'
  | 'paused'
  | 'grant'
  | 'denied'
  | 'review'
  | 'not_started'
  | 'unconfirmed'
  | 'disabled'
  | 'public_https'
  | 'navigation'
  | 'http'
  | 'browser_missing'
  | 'content'
  | 'receipt'

export function diagnostic(
  component: 'parent.broker' | 'parent.software' | 'guest.browser',
  operation: string,
  rule: Rule,
  field?: string,
) {
  return {
    code: 'AGENT_OPERATION_FAILED' as const,
    component,
    operation,
    rule,
    ...(field && { field }),
    retryable: rule === 'busy' || rule === 'rate_limit',
  }
}
export type Diagnostic = ReturnType<typeof diagnostic>
