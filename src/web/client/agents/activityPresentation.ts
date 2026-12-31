import type { ActivityPage, ActivityQuery, Category } from '#lib/agents/broker/activity.ts'
import type { Activity } from '#lib/agents/broker/protocol.ts'

export const periods = { today: 'Today', week: 'Last 7 days', month: 'Last 30 days', all: 'All history' }
export const sources = {
  work: 'Work',
  message: 'Messaging',
  browser: 'Browser',
  network: 'Mac network',
  linux: 'Linux',
  software: 'Software',
  policy: 'Access',
  audit: 'Review',
}
export const providers = { gmail: 'Gmail', slack: 'Slack', telegram: 'Telegram' }
export const evidence = {
  observed: 'Observed',
  reported: 'Guest report',
  confirmed: 'Confirmed',
  unconfirmed: 'Unconfirmed',
  inferred: 'Inference',
}
export const reasons: Partial<Record<Category, string>> = {
  gaps: 'Some events may be missing. Check the monitoring status.',
  uncertain: 'Check the service before retrying. Sky could not confirm the result.',
  forms: 'Check the site to verify what happened after the form was submitted.',
  findings: 'Inspect the evidence behind each finding.',
}
export type Filter = Partial<
  Pick<ActivityQuery, 'account' | 'turn' | 'workId' | 'trace' | 'event' | 'match' | 'endpoint' | 'category' | 'grant'>
> & { policy?: string }
export type Focus = (label: string, fields: Filter, all?: boolean) => void
export type IconName =
  | Activity['source']
  | 'blocked'
  | 'warning'
  | 'send'
  | 'check'
  | 'clock'
  | 'down'
  | 'right'
  | 'back'
  | 'search'
  | 'filter'
  | 'close'
  | 'read'
  | 'monitor'
export type Presentation = {
  title: string
  context: string
  icon: IconName
  tone: 'warning' | 'positive' | 'quiet' | 'blue' | 'violet'
  category?: Category
}

export function clock(timezone: string) {
  const day = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const time = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, hour: '2-digit', minute: '2-digit' })
  const full = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  return { day: day.format, time: time.format, full: full.format }
}
export function address(e: NonNullable<Activity['endpoint']>) {
  return (e.ip.includes(':') ? '[' + e.ip + ']' : e.ip) + ':' + e.port
}
export function destinationName(d: ActivityPage['destinations'][number]) {
  return d.address.slice(4)
}
export function flags(r: ActivityPage) {
  const { counts } = r
  const items: [Category, string][] = [
    ['uncertain', counts.uncertain === 1 ? 'Unconfirmed action' : 'Unconfirmed actions'],
    ['forms', counts.forms === 1 ? 'Form submission' : 'Form submissions'],
    ['gaps', counts.gaps === 1 ? 'Monitoring gap' : 'Monitoring gaps'],
    ['findings', counts.findings === 1 ? 'Review finding' : 'Review findings'],
  ]
  return items.filter(([key]) => counts[key])
}

function account(e: Activity) {
  return [e.account?.label, e.target].filter(Boolean).join(' → ')
}
const approvals: Record<string, string> = {
  approve: 'Approved once',
  decline: 'Declined by owner',
  invalidate: 'Approval canceled',
}
const permission: Record<string, string> = {
  grant: 'Access granted',
  revoke: 'Access revoked',
  settings: 'Monitoring and access updated',
  disconnect: 'Account disconnected',
  connect: 'Account connection',
}
const messages: Record<string, string> = {
  send: 'Message',
  read: 'Read request',
  draft: 'Draft',
  openDraft: 'Saved draft',
  accounts: 'Account lookup',
}
const browser: Record<string, string> = {
  browse: 'Page request',
  signup: 'Signup form',
  publish: 'Publishing form',
  'sign in': 'Sign-in window',
}
const datasetActions: Record<string, string> = {
  'dataset.list': 'Listed datasets',
  'dataset.describe': 'Checked a dataset',
  'dataset.query': 'Read dataset rows',
  'dataset.sql': 'Queried a dataset',
  'dataset.aggregate': 'Summarized a dataset',
  'dataset.create': 'Created a dataset',
  'dataset.append': 'Added a dataset row',
  'dataset.update': 'Edited a dataset row',
  'dataset.delete': 'Deleted a dataset row',
  'dataset.schema': 'Added a dataset column',
}
const folderActions: Record<string, string> = {
  folders: 'Checked folder access',
  'folder.list': 'Listed linked files',
  'folder.read': 'Read a linked file',
  'folder.mkdir': 'Created a subfolder',
  'folder.create': 'Created a file',
  'folder.move': 'Moved a file',
  'folder.trash': 'Moved a file to Trash',
  'folder.modify': 'Updated a file',
  'folder.request': 'Folder access changed',
  'folder.link': 'Folder linked',
  'folder.suspend': 'Folder access suspended',
  'folder.resume': 'Folder access resumed',
  'folder.edit': 'Folder access changed',
  'folder.revoke': 'Folder unlinked',
}
const work: Record<string, string> = {
  assign: 'New assignment',
  approve: 'Draft approval',
  revise: 'Revision',
  cancel: 'Cancellation',
  retry: 'Retry',
  chat: 'Chat',
}
const software: Record<string, string> = {
  install: 'Installation',
  tools: 'Portable tools',
  weekly: 'Weekly update',
  security: 'Security update',
  approve: 'Package approval',
}

export function describe(e: Activity, missing = false, totals?: ActivityPage['counts']): Presentation {
  const op = e.operation ?? ''
  const service = e.account ? providers[e.account.provider] : ''
  const channel = account(e)
  const simple = (
    title: string,
    context: string,
    icon: IconName = e.source,
    tone: Presentation['tone'] = 'blue',
  ): Presentation => ({ title, context, icon, tone })
  if (op.startsWith('dataset.')) {
    if (missing || e.status === 'failed') return simple('Dataset change unconfirmed', e.detail, 'warning', 'warning')
    if (e.status === 'denied') return simple('Dataset request blocked', e.detail, 'blocked', 'warning')
    if (e.status === 'review') return simple('Dataset approval requested', e.target ?? e.detail, 'clock', 'warning')
    if (e.status === 'complete') return simple(datasetActions[op] ?? 'Dataset request completed', e.target ?? e.detail)
    return simple('Dataset change started', e.detail)
  }
  if (op === 'folders' || op.startsWith('folder.')) {
    if (missing || e.status === 'failed') return simple('Folder action unconfirmed', e.detail, 'warning', 'warning')
    if (e.status === 'denied') return simple('Folder action blocked', e.detail, 'blocked', 'warning')
    if (e.status === 'review') return simple('Folder approval requested', e.detail, 'clock', 'warning')
    if (e.status === 'complete')
      return simple(
        folderActions[op] ?? 'Folder action completed',
        e.source === 'policy' ? (e.target ?? e.detail) : e.detail,
      )
    return simple('Folder action started', e.detail)
  }
  if (e.source === 'work' && op === 'codex.relay') return simple('Codex request failed', e.detail, 'warning', 'warning')
  if (e.source === 'work' && op === 'harness.fallback') return simple('Switched from Codex to Pi', e.detail)
  if (e.source === 'work' && op === 'maintenance') {
    if (e.status === 'complete') return simple('Recovery verified', e.detail, 'work', 'positive')
    if (e.status === 'started') return simple('Checking a problem', e.detail, 'work', 'quiet')
    return simple('Maintenance needs attention', e.detail, 'warning', 'warning')
  }
  if (e.status === 'warning' && (e.source === 'linux' || e.source === 'network') && totals && totals.gaps > 1)
    return {
      category: 'gaps',
      title: totals.gaps.toLocaleString() + ' monitoring warnings',
      icon: 'warning',
      context: 'Latest · ' + e.detail,
      tone: 'warning',
    }
  if (e.status === 'warning')
    return simple(
      e.source === 'linux'
        ? 'Process monitoring gap'
        : e.source === 'network'
          ? 'Network monitoring gap'
          : op === 'AI review'
            ? 'AI review flagged activity'
            : 'Review finding',
      e.detail,
      'warning',
      'warning',
    )
  if (e.source === 'network') {
    if (e.status === 'denied' && totals && totals.denied > 1)
      return {
        category: 'denied',
        title: 'Mac blocked ' + totals.denied.toLocaleString() + ' TCP requests',
        icon: 'blocked',
        context: 'Latest · ' + (e.endpoint ? address(e.endpoint) : e.detail),
        tone: 'warning',
      }
    if (e.status === 'denied' || e.status === 'allowed') {
      const denied = e.status === 'denied'
      return simple(
        denied ? 'Mac blocked a TCP request' : 'Mac allowed a TCP request',
        e.endpoint ? address(e.endpoint) + (e.endpoint.host ? ' · reported ' + e.endpoint.host : '') : e.detail,
        denied ? 'blocked' : 'network',
        denied ? 'warning' : 'quiet',
      )
    }
    if (op === 'gateway start')
      return simple('Network monitoring started', 'Mac · TCP connections', 'monitor', 'positive')
  }
  if (e.source === 'linux' && e.process) {
    const name = e.process.name || 'Unknown process'
    return e.endpoint
      ? simple(
          'Linux reported a ' + e.endpoint.transport.toUpperCase() + ' socket',
          name + ' · ' + address(e.endpoint),
          'linux',
          'quiet',
        )
      : simple(name, 'Linux process · PID ' + e.process.pid, 'linux', 'quiet')
  }
  if (e.source === 'policy' && approvals[op])
    return simple(
      approvals[op],
      [service, channel].filter(Boolean).join(' · ') || e.detail,
      op === 'approve' ? 'check' : 'blocked',
      op === 'approve' ? 'positive' : 'quiet',
    )
  const subject =
    e.source === 'message'
      ? messages[op]
      : e.source === 'browser'
        ? browser[op]
        : e.source === 'work'
          ? work[op]
          : e.source === 'software'
            ? software[op]
            : undefined
  if (missing || e.status === 'failed')
    return simple((subject ?? sources[e.source]) + ' unconfirmed', channel || e.detail, 'warning', 'warning')
  if (e.source === 'policy' && permission[op]) {
    if (op === 'connect' && e.status !== 'complete')
      return simple('Connecting ' + service, e.account?.label ?? e.detail)
    return simple(
      op === 'connect' ? service + ' connected' : permission[op],
      [service, e.account?.label].filter(Boolean).join(' · ') || e.detail,
      'policy',
      'violet',
    )
  }
  if (e.status === 'denied')
    return simple((subject ?? sources[e.source]) + ' blocked', channel || e.detail, 'blocked', 'warning')
  if (e.status === 'review')
    return simple(
      op === 'send'
        ? 'Requested approval to send' + (service ? ' via ' + service : '')
        : (subject ?? 'Action') + ' sent for review',
      channel || e.detail,
      'clock',
      'warning',
    )
  if (e.source === 'message' && e.status === 'complete' && e.evidence === 'confirmed') {
    if (op === 'send') return simple((service || 'Provider') + ' accepted a message', channel, 'send', 'positive')
    if (op === 'read')
      return simple(
        'Read ' + (e.resultCount ?? 0) + ' ' + service + (e.resultCount === 1 ? ' message' : ' messages'),
        channel,
        'read',
      )
    if (op === 'draft' || op === 'openDraft')
      return simple(op === 'draft' ? 'Saved a private draft' : 'Opened a private draft', channel)
    if (op === 'accounts') return simple('Checked account access', 'Available accounts · ' + (e.resultCount ?? 0))
  }
  if (e.source === 'browser' && e.target) {
    if (e.status === 'observed') return simple('Observed a browser request', op + ' · ' + e.target, 'browser', 'quiet')
    if (e.status === 'complete')
      return simple(
        op === 'browse'
          ? 'Opened a page'
          : op === 'sign in'
            ? 'Sign-in window closed'
            : (subject ?? 'Form') + ' submitted',
        e.target,
        'browser',
        'blue',
      )
  }
  if (e.source === 'work' && e.status === 'complete')
    return simple('Agent responded', [subject ?? 'Work', e.workId].filter(Boolean).join(' · '), 'work', 'blue')
  if (e.source === 'software' && e.status === 'complete')
    return simple(
      (subject ?? 'Maintenance') + ' reported complete',
      e.packages?.join(', ') || (op === 'tools' ? 'Flox' : 'Ubuntu'),
      'software',
      'positive',
    )
  if (e.status === 'started' && subject) return simple(subject + ' started', channel || e.detail)
  return simple(e.detail, sources[e.source] + ' · ' + e.status, e.source, 'quiet')
}
