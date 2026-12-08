import { linkedInUrl, type LinkedInImport, type LinkedInImportPhase } from '#lib/linkedin/types.ts'

export type SocialNetwork = 'linkedin' | 'x' | 'instagram'
export type SocialImportPhase = LinkedInImportPhase

export interface SocialOrganization {
  name: string
  linkedin?: string
}

export interface SocialDraft {
  network: SocialNetwork
  url: string
  name: string
  aliases: string[]
  title: string
  location: string
  about: string
  sites: string[]
  emailBusiness: string[]
  current: SocialOrganization[]
  past: SocialOrganization[]
  warning?: string
}

export interface SocialImport {
  id: string
  network: SocialNetwork
  url: string
  status: 'running' | 'complete' | 'failed'
  stage: string
  phase?: SocialImportPhase
  elapsedSeconds?: number
  draft?: SocialDraft
  error?: string
  dismissed?: boolean
}

export interface SocialImportHost {
  start: (network: SocialNetwork, input: string) => Promise<SocialImport>
  status: () => Promise<SocialImport | null>
  cancel: (id: string) => Promise<void>
  dismiss: (id: string) => Promise<void>
  networks?: Record<SocialNetwork, boolean>
}

export const SOCIAL_NETWORK_LABEL: Record<SocialNetwork, string> = {
  linkedin: 'LinkedIn',
  x: 'X',
  instagram: 'Instagram',
}

const X_RESERVED = new Set([
  'about',
  'compose',
  'explore',
  'hashtag',
  'home',
  'i',
  'intent',
  'jobs',
  'login',
  'logout',
  'messages',
  'notifications',
  'privacy',
  'search',
  'settings',
  'share',
  'signup',
  'tos',
])

const INSTAGRAM_RESERVED = new Set([
  'about',
  'accounts',
  'api',
  'developer',
  'direct',
  'explore',
  'legal',
  'p',
  'privacy',
  'reel',
  'reels',
  'stories',
  'terms',
  'tv',
])

/** Detect which supported social network a pasted profile URL belongs to. */
export function detectSocialNetwork(value: string): SocialNetwork | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  if (/^(?:[a-z]{2,3}\.)?linkedin\.com$/.test(host) && /^\/in\/[^/]+/.test(url.pathname)) return 'linkedin'
  if (/^(?:(?:www|mobile)\.)?(?:x\.com|twitter\.com)$/.test(host) && /^\/[^/]+/.test(url.pathname)) return 'x'
  if (/^(?:www\.)?instagram\.com$/.test(host) && /^\/[^/]+/.test(url.pathname)) return 'instagram'
  return null
}

/** Canonical X profile URL from a handle (`@jane_doe`, `jane_doe`) or x.com / twitter.com URL. */
export function xProfileUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error('Enter an X handle or profile URL.')
  let handle = ''
  if (/^https?:\/\//i.test(trimmed) || /^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\//i.test(trimmed)) {
    let url: URL
    try {
      url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    } catch {
      throw new Error('Use an X handle like @jane_doe or a URL beginning with https://x.com/.')
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !/^(?:(?:www|mobile)\.)?(?:x\.com|twitter\.com)$/i.test(url.hostname)
    ) {
      throw new Error('Use an X handle like @jane_doe or a URL beginning with https://x.com/.')
    }
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts.length !== 1) throw new Error('Use a direct X profile URL like https://x.com/jane_doe.')
    handle = parts[0].replace(/^@/, '')
  } else {
    handle = trimmed.replace(/^@/, '')
  }
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(handle) || X_RESERVED.has(handle.toLowerCase())) {
    throw new Error('Use a valid X handle (1–15 letters, numbers, or underscores).')
  }
  return `https://x.com/${handle}`
}

/** Canonical Instagram profile URL from a handle (`@jane.doe`, `jane.doe`) or instagram.com URL. */
export function instagramProfileUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error('Enter an Instagram handle or profile URL.')
  let handle = ''
  if (/^https?:\/\//i.test(trimmed) || /^(?:www\.)?instagram\.com\//i.test(trimmed)) {
    let url: URL
    try {
      url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    } catch {
      throw new Error('Use an Instagram handle like @jane.doe or a URL beginning with https://www.instagram.com/.')
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !/^(?:www\.)?instagram\.com$/i.test(url.hostname)
    ) {
      throw new Error('Use an Instagram handle like @jane.doe or a URL beginning with https://www.instagram.com/.')
    }
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts.length !== 1)
      throw new Error('Use a direct Instagram profile URL like https://www.instagram.com/jane.doe/.')
    handle = parts[0].replace(/^@/, '')
  } else {
    handle = trimmed.replace(/^@/, '')
  }
  if (
    !/^[a-zA-Z0-9._]{1,30}$/.test(handle) ||
    handle.startsWith('.') ||
    handle.endsWith('.') ||
    handle.includes('..') ||
    INSTAGRAM_RESERVED.has(handle.toLowerCase())
  ) {
    throw new Error('Use a valid Instagram handle (letters, numbers, periods, or underscores).')
  }
  return `https://www.instagram.com/${handle}/`
}

/** Canonical profile URL for any supported social network. */
export function socialProfileUrl(network: SocialNetwork, value: string): string {
  if (network === 'linkedin') return linkedInUrl(value)
  if (network === 'x') return xProfileUrl(value)
  return instagramProfileUrl(value)
}

/** Adapt a LinkedInImport from the untouched LinkedIn module into the shared SocialImport shape. */
export function socialImportFromLinkedIn(job: LinkedInImport): SocialImport {
  return {
    id: job.id,
    network: 'linkedin',
    url: job.url,
    status: job.status,
    stage: job.stage,
    phase: job.phase,
    elapsedSeconds: job.elapsedSeconds,
    ...(job.error ? { error: job.error } : {}),
    ...(job.dismissed ? { dismissed: job.dismissed } : {}),
    ...(job.draft
      ? {
          draft: {
            network: 'linkedin',
            url: job.draft.url,
            name: job.draft.name,
            aliases: [],
            title: job.draft.title,
            location: job.draft.location,
            about: job.draft.about,
            sites: [job.draft.url],
            emailBusiness: [],
            current: job.draft.current,
            past: job.draft.past,
            ...(job.draft.warning ? { warning: job.draft.warning } : {}),
          },
        }
      : {}),
  }
}
