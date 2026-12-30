/**
 * URL routing for Agents:
 * - `/agents` — directory
 * - `/agents/new` and `/agents/new/<session>` — agent builder
 * - `/agents/<key>` — Chat (default)
 * - `/agents/<key>/needs-you` — Needs You
 * - `/agents/<key>/work` and `/agents/<key>/work/<assignment>` — Work list and detail
 * - `/agents/<key>/apps` and `/agents/<key>/apps/<slug>` — Agent Living Apps shelf and detail
 * - `/agents/<key>/heartbeat` — Heartbeat
 * - `/agents/<key>/activity` — Activity
 * - `/agents/<key>/settings` and `/agents/<key>/settings/<section>` — Settings hub and sub-pages
 */

export const AGENTS_HREF = '/agents'
export const agentTabs = {
  chat: 'Chat',
  'needs-you': 'Needs You',
  work: 'Work',
  apps: 'Apps',
  heartbeat: 'Heartbeat',
  activity: 'Activity',
  money: 'Money',
  settings: 'Settings',
} as const
export type AgentTab = keyof typeof agentTabs
export type AgentView = (typeof agentTabs)[AgentTab]
export type AgentSettingsSection =
  | 'identity'
  | 'accounts'
  | 'purchasing'
  | 'resources'
  | 'models'
  | 'machine'
  | 'security'
  | 'software'
  | 'danger'

export type AgentRoute =
  | { kind: 'list' }
  | { kind: 'new'; session: string | null }
  | {
      kind: 'agent'
      key: string
      tab: AgentTab
      assignment: string | null
      app: string | null
      stage?: boolean
      section: AgentSettingsSection | null
    }

export const SETTINGS_SECTION_TITLES: Record<AgentSettingsSection, string> = {
  identity: 'Identity & Brief',
  accounts: 'Accounts & Permissions',
  purchasing: 'Purchasing',
  resources: 'Resources',
  models: 'AI & Shared Models',
  machine: 'Machine & Work Limits',
  security: 'Security & Controls',
  software: 'Software & Updates',
  danger: 'Danger Zone',
}

const LEGACY_TABS: Record<string, AgentTab> = {
  chat: 'chat',
  work: 'work',
  apps: 'apps',
  activity: 'activity',
  money: 'money',
  settings: 'settings',
  profile: 'settings',
}

const SETTINGS_SECTIONS = new Set<AgentSettingsSection>([
  'identity',
  'accounts',
  'purchasing',
  'resources',
  'models',
  'machine',
  'security',
  'software',
  'danger',
])

function decode(segment: string | undefined): string | null {
  if (!segment) return null
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

export function agentRouteOf(pathname: string): AgentRoute | null {
  if (pathname !== AGENTS_HREF && !pathname.startsWith(`${AGENTS_HREF}/`)) return null
  const rest = pathname.slice(AGENTS_HREF.length).replace(/^\/+|\/+$/g, '')
  if (!rest) return { kind: 'list' }
  const segments = rest.split('/')
  const first = decode(segments[0])
  if (!first || first === '_api') return null
  if (first === 'new') {
    const raw = segments[1]
    if (!raw) return { kind: 'new', session: null }
    return { kind: 'new', session: decode(raw) ?? raw }
  }
  const second = decode(segments[1])
  if (second === 'work') {
    return { kind: 'agent', key: first, tab: 'work', assignment: decode(segments[2]), app: null, section: null }
  }
  if (second === 'apps') {
    const rawApp = decode(segments[2])
    const app = rawApp && rawApp !== '_api' ? rawApp : null
    const stage = app !== null && decode(segments[3]) === 'stage'
    return {
      kind: 'agent',
      key: first,
      tab: 'apps',
      assignment: null,
      app,
      ...(stage && { stage: true }),
      section: null,
    }
  }
  if (second === 'needs-you' || second === 'activity' || second === 'heartbeat') {
    return { kind: 'agent', key: first, tab: second, assignment: null, app: null, section: null }
  }
  if (second === 'money') {
    return { kind: 'agent', key: first, tab: 'money', assignment: null, app: null, section: null }
  }
  if (second === 'settings' || second === 'profile') {
    const decoded = decode(segments[2])
    const rawSection = (decoded === 'knowledge' ? 'resources' : decoded) as AgentSettingsSection | null
    const section = rawSection && SETTINGS_SECTIONS.has(rawSection) ? rawSection : null
    return { kind: 'agent', key: first, tab: 'settings', assignment: null, app: null, section }
  }
  return { kind: 'agent', key: first, tab: 'chat', assignment: null, app: null, section: null }
}

export function agentHref(key: string, tab: AgentTab = 'chat'): string {
  const base = `${AGENTS_HREF}/${encodeURIComponent(key)}`
  return tab === 'chat' ? base : `${base}/${tab}`
}

export function agentWorkHref(key: string, assignment?: string | null): string {
  const base = agentHref(key, 'work')
  return assignment ? `${base}/${encodeURIComponent(assignment)}` : base
}

export function agentAppHref(key: string, slug?: string | null, focus?: string): string {
  const base = agentHref(key, 'apps')
  if (!slug) return base
  return base + '/' + encodeURIComponent(slug) + (focus ? '?focus=' + encodeURIComponent(focus) : '')
}

export function agentAppStageHref(key: string, slug: string): string {
  return `${agentAppHref(key, slug)}/stage`
}

export function agentSettingsHref(key: string, section?: AgentSettingsSection | null): string {
  const base = agentHref(key, 'settings')
  return section ? `${base}/${section}` : base
}

export function newAgentHref(options?: {
  session?: string | null
  step?: string | number
  revision?: number
  fresh?: boolean
  collections?: readonly string[]
}): string {
  const base = options?.session ? `${AGENTS_HREF}/new/${encodeURIComponent(options.session)}` : `${AGENTS_HREF}/new`
  const params = new URLSearchParams()
  if (options?.step !== undefined) params.set('step', String(options.step))
  if (options?.revision !== undefined) params.set('revision', String(options.revision))
  if (options?.fresh) params.set('fresh', '1')
  for (const id of options?.collections ?? []) params.append('collection', id)
  return params.size ? `${base}?${params}` : base
}

/** Normalize retired query-param agent links (`?tab=`, `?assignment=`, `?session=`), `/profile`, and `/chat` to canonical paths. */
export function legacyAgentPath(pathname: string, search: string, hash = ''): string | null {
  const route = agentRouteOf(pathname)
  if (!route || route.kind === 'list') return null
  const params = new URLSearchParams(search)

  if (route.kind === 'new') {
    const session = !route.session ? params.get('session') : null
    if (!session) return null
    params.delete('session')
    const base = `${AGENTS_HREF}/new/${encodeURIComponent(session)}`
    return `${base}${params.size ? `?${params}` : ''}${hash}`
  }

  // Reviews used to open over whichever agent tab the owner was on.
  const request = params.get('request')
  if (route.tab !== 'needs-you' && request?.startsWith('request:')) {
    return agentHref(route.key, 'needs-you') + '?request=' + encodeURIComponent(request) + hash
  }
  const assignment = params.get('assignment')
  if (assignment) {
    params.delete('assignment')
    params.delete('tab')
    const base = agentWorkHref(route.key, assignment)
    return `${base}${params.size ? `?${params}` : ''}${hash}`
  }

  const rawTab = params.get('tab')
  const mappedTab = rawTab ? LEGACY_TABS[rawTab] : undefined
  if (mappedTab) {
    params.delete('tab')
    const base = agentHref(route.key, mappedTab)
    return `${base}${params.size ? `?${params}` : ''}${hash}`
  }

  const rest = pathname.slice(AGENTS_HREF.length).replace(/^\/+|\/+$/g, '')
  const sub = rest.split('/')[1]
  if (sub === 'chat') {
    const base = agentHref(route.key, 'chat')
    return `${base}${params.size ? `?${params}` : ''}${hash}`
  }
  if (sub === 'profile' || (sub === 'settings' && rest.split('/')[2] === 'knowledge')) {
    const base = agentSettingsHref(route.key, route.section)
    return `${base}${params.size ? `?${params}` : ''}${hash}`
  }

  return null
}
