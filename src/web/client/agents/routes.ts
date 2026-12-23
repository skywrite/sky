/**
 * URL routing for Agents:
 * - `/agents` — directory
 * - `/agents/new` and `/agents/new/<session>` — agent builder
 * - `/agents/<key>` — Chat (default)
 * - `/agents/<key>/work` and `/agents/<key>/work/<assignment>` — Work list and detail
 * - `/agents/<key>/activity` — Activity
 * - `/agents/<key>/profile` — Profile
 */

export const AGENTS_HREF = '/agents'
export type AgentTab = 'chat' | 'work' | 'activity' | 'profile'

export type AgentRoute =
  | { kind: 'list' }
  | { kind: 'new'; session: string | null }
  | { kind: 'agent'; key: string; tab: AgentTab; assignment: string | null }

const TABS = new Set<AgentTab>(['chat', 'work', 'activity', 'profile'])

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
    return { kind: 'agent', key: first, tab: 'work', assignment: decode(segments[2]) }
  }
  if (second === 'activity' || second === 'profile') {
    return { kind: 'agent', key: first, tab: second, assignment: null }
  }
  return { kind: 'agent', key: first, tab: 'chat', assignment: null }
}

export function agentHref(key: string, tab: AgentTab = 'chat'): string {
  const base = `${AGENTS_HREF}/${encodeURIComponent(key)}`
  return tab === 'chat' ? base : `${base}/${tab}`
}

export function agentWorkHref(key: string, assignment?: string | null): string {
  const base = agentHref(key, 'work')
  return assignment ? `${base}/${encodeURIComponent(assignment)}` : base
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

/** Normalize retired query-param agent links (`?tab=`, `?assignment=`, `?session=`) and `/chat` to path URLs. */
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

  const assignment = params.get('assignment')
  if (assignment) {
    params.delete('assignment')
    params.delete('tab')
    const base = agentWorkHref(route.key, assignment)
    return `${base}${params.size ? `?${params}` : ''}${hash}`
  }

  const tab = params.get('tab') as AgentTab | null
  if (tab && TABS.has(tab)) {
    params.delete('tab')
    const base = agentHref(route.key, tab)
    return `${base}${params.size ? `?${params}` : ''}${hash}`
  }

  const rest = pathname.slice(AGENTS_HREF.length).replace(/^\/+|\/+$/g, '')
  if (rest.split('/')[1] === 'chat') {
    const base = agentHref(route.key, 'chat')
    return `${base}${params.size ? `?${params}` : ''}${hash}`
  }

  return null
}
