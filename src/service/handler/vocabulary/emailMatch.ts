/**
 * Email-address matching against notebook people and orgs:
 * - Maps email domains to organizations from both org websites and single-org coworkers' emails.
 * - Matches unrecognized email chips against existing people (exact email, full name, partial
 *   surname, surname initial, or first name at a matching org) without false matches across orgs.
 * - Infers a new-person draft (name, email kind, org) when no existing person matches a clear
 *   `first.last@domain` address.
 */

import { orgNameKey } from '#commands/all/org/lib/name.ts'
import { contactEmails } from '#lib/calendarScheduler/people.ts'

export interface EmailPersonCandidate {
  value: string
  aliases: string[]
  path: string
  brief?: string
  emails: string[]
  businessEmails: string[]
  currentOrgs: string[]
  pastOrgs: string[]
}

/** Extract work/business email addresses for org-domain inference, leaving explicit `email.personal` out. */
export function businessEmailsOf(raw: unknown): string[] {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return contactEmails((raw as Record<string, unknown>)['business'])
  }
  return contactEmails(raw).filter((email) => emailKindFor(email) === 'business')
}

export interface EmailOrgSource {
  name: string
  aliases: string[]
  sites: string[]
}

export interface EmailPersonDraft {
  name: string
  email: string
  emailKind: 'business' | 'personal'
  org?: string
}

export interface EmailSuggestionMatch {
  candidate: EmailPersonCandidate
  tier: number
  orgAffinity: number
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

const CONSUMER_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'yahoo.com',
  'ymail.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'msn.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'fastmail.com',
  'fastmail.fm',
  'hey.com',
  'zoho.com',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'tutanota.com',
  'tuta.io',
  'tuta.com',
  'comcast.net',
  'verizon.net',
  'att.net',
  'sbcglobal.net',
  'cox.net',
  'charter.net',
  'earthlink.net',
  'duck.com',
  'mailbox.org',
  'runbox.com',
  'qq.com',
  '163.com',
  '126.com',
  'naver.com',
  'orange.fr',
  'free.fr',
  'wanadoo.fr',
  'laposte.net',
  'web.de',
  't-online.de',
  'btinternet.com',
  'sky.com',
])

const SHARED_WEB_HOST_RE =
  /(^|\.)(linkedin\.com|instagram\.com|x\.com|twitter\.com|facebook\.com|github\.com|wikipedia\.org|youtube\.com|medium\.com|substack\.com|crunchbase\.com|bloomberg\.com|linktr\.ee|notion\.so|notion\.site|t\.me|discord\.gg|discord\.com|slack\.com)$/i

/** Multi-label public suffixes that must never be matched as an organization's root domain. */
const MULTI_LABEL_PUBLIC_SUFFIX: ReadonlySet<string> = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'org.au',
  'net.au',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.br',
  'com.mx',
  'co.nz',
  'co.il',
  'co.in',
  'com.sg',
  'com.hk',
  'com.cn',
  'co.kr',
  'com.tw',
  'co.za',
])

const AUTOMATED_OR_ROLE_TOKENS: ReadonlySet<string> = new Set([
  'noreply',
  'no-reply',
  'no_reply',
  'donotreply',
  'do-not-reply',
  'do_not_reply',
  'mailer-daemon',
  'mailer',
  'postmaster',
  'hostmaster',
  'webmaster',
  'abuse',
  'root',
  'daemon',
  'bounce',
  'bounces',
  'notifications',
  'notification',
  'alerts',
  'alert',
  'updates',
  'update',
  'newsletter',
  'news',
  'digest',
  'billing',
  'receipts',
  'receipt',
  'invoice',
  'invoices',
  'payments',
  'payroll',
  'support',
  'help',
  'helpdesk',
  'desk',
  'info',
  'information',
  'hello',
  'contact',
  'sales',
  'admin',
  'administrator',
  'team',
  'press',
  'media',
  'pr',
  'ir',
  'legal',
  'counsel',
  'security',
  'compliance',
  'audit',
  'privacy',
  'hr',
  'jobs',
  'careers',
  'recruiting',
  'talent',
  'people',
  'calendar',
  'office',
  'accounts',
  'accounting',
  'finance',
  'feedback',
  'marketing',
  'comms',
  'communications',
  'ops',
  'operations',
  'devops',
  'engineering',
  'partners',
  'partnerships',
  'onboarding',
  'service',
  'services',
  'events',
  'investors',
  'board',
  'founders',
  'ceo',
  'cto',
  'cfo',
  'ciso',
  'bot',
  'automated',
  'unsubscribe',
  'subscribe',
  'reply',
  'mail',
  'email',
  'status',
  'monitoring',
  'test',
  'demo',
  'example',
  'unknown',
  'guest',
  'member',
  'user',
  'customer',
  'client',
  'vendor',
  'no',
  'do',
  'not',
])

export function isEmailAddress(value: string): boolean {
  return EMAIL_RE.test(value.trim())
}

export function isPersonalEmailDomain(domain: string): boolean {
  return CONSUMER_DOMAINS.has(domain.trim().toLowerCase())
}

export function emailKindFor(email: string): 'business' | 'personal' {
  const parsed = parseEmailParts(email)
  return parsed && isPersonalEmailDomain(parsed.domain) ? 'personal' : 'business'
}

export function parseEmailParts(raw: string): { normalized: string; local: string; domain: string } | null {
  const normalized = raw.trim().toLowerCase()
  if (!EMAIL_RE.test(normalized)) return null
  const at = normalized.lastIndexOf('@')
  const rawLocal = normalized.slice(0, at)
  const domain = normalized.slice(at + 1)
  if (!rawLocal || !domain) return null
  const plus = rawLocal.indexOf('+')
  const local = plus > 0 ? rawLocal.slice(0, plus) : rawLocal
  return { normalized, local, domain }
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function hostnameOf(value: string): string {
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

function isAutomatedLocal(local: string): boolean {
  const folded = fold(local)
  if (AUTOMATED_OR_ROLE_TOKENS.has(folded)) return true
  const compact = folded.replace(/[._-]+/g, '')
  if (
    AUTOMATED_OR_ROLE_TOKENS.has(compact) ||
    compact.includes('noreply') ||
    compact.includes('donotreply') ||
    compact.includes('mailerdaemon')
  ) {
    return true
  }
  return false
}

/**
 * Map email domains to organization names from two sources:
 * 1. Each organization's own websites (`site` / `sites`), excluding shared social/directory hosts.
 * 2. Coworkers' business emails on profiles with a single current organization (so a subsidiary or
 *    country TLD like `atlas.eu` still maps to `Atlas` when the org's website is `atlas.com`).
 */
export function buildOrgDomains(
  orgs: readonly EmailOrgSource[],
  people: readonly Pick<EmailPersonCandidate, 'currentOrgs' | 'businessEmails'>[],
): Map<string, string[]> {
  const canonicalOrg = new Map<string, string>()
  const siteDomains = new Map<string, Set<string>>()

  for (const org of orgs) {
    const canonical = org.name.trim()
    if (!canonical) continue
    for (const label of [canonical, ...org.aliases]) {
      const key = orgNameKey(label)
      if (key) canonicalOrg.set(key, canonical)
    }
    for (const site of org.sites) {
      const host = hostnameOf(site)
      if (!host || isPersonalEmailDomain(host) || SHARED_WEB_HOST_RE.test(host)) continue
      const set = siteDomains.get(host) ?? new Set<string>()
      set.add(canonical)
      siteDomains.set(host, set)
    }
  }

  const coworkerTallies = new Map<string, Map<string, { name: string; count: number }>>()
  for (const person of people) {
    // Skip multi-org people so board/advisory memberships don't misattribute one company's domain.
    if (person.currentOrgs.length !== 1) continue
    const rawOrg = person.currentOrgs[0]!.trim()
    const key = orgNameKey(rawOrg)
    if (!key) continue
    const orgName = canonicalOrg.get(key) ?? rawOrg
    const seenDomains = new Set<string>()
    for (const email of person.businessEmails) {
      const parsed = parseEmailParts(email)
      if (!parsed || isPersonalEmailDomain(parsed.domain) || SHARED_WEB_HOST_RE.test(parsed.domain)) continue
      if (seenDomains.has(parsed.domain)) continue
      seenDomains.add(parsed.domain)
      const tally = coworkerTallies.get(parsed.domain) ?? new Map<string, { name: string; count: number }>()
      const entry = tally.get(key)
      if (entry) entry.count++
      else tally.set(key, { name: orgName, count: 1 })
      coworkerTallies.set(parsed.domain, tally)
    }
  }

  const domains = new Map<string, string[]>()
  for (const [host, names] of siteDomains) domains.set(host, [...names])

  for (const [domain, tally] of coworkerTallies) {
    if (domains.has(domain)) continue
    const ranked = [...tally.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    const [top, second] = ranked
    if (!top) continue
    if (!second || top.count >= 2 * second.count) {
      domains.set(domain, [top.name])
    } else if (top.count === second.count) {
      domains.set(domain, [top.name, second.name])
    }
  }

  return domains
}

/** Resolve the organization name(s) associated with an email domain (exact host, then parent domain). */
export function orgsForDomain(domain: string, orgDomains: ReadonlyMap<string, string[]>): string[] {
  const clean = domain.trim().toLowerCase()
  if (!clean || isPersonalEmailDomain(clean)) return []
  const direct = orgDomains.get(clean)
  if (direct) return direct
  const parts = clean.split('.')
  for (let i = 1; i <= parts.length - 2; i++) {
    const parent = parts.slice(i).join('.')
    if (MULTI_LABEL_PUBLIC_SUFFIX.has(parent)) break
    const hit = orgDomains.get(parent)
    if (hit) return hit
  }
  return []
}

function sameNamePart(a: string, b: string): boolean {
  if (a === b) return true
  if (a.includes('-') || b.includes('-')) return a.replaceAll('-', '') === b.replaceAll('-', '')
  return false
}

/**
 * How well an email local-part matches one spelling of a person's name.
 * Lower tier is stronger:
 *   1 = full name (`jane.doe`, `anne-marie.dupont`, `janedoe`, `doe.jane`)
 *   2 = first + surname prefix >= 2 chars (`nadia.sa`, `nadiasa`) or first initial(s) + full surname (`am.dupont`, `jdoe`)
 *   3 = first + 1-letter surname initial (`sam.b`, `samb`)
 *   4 = first name only (`alex`) or single-word alias
 */
function matchLocalToSpelling(local: string, spelling: string): { tier: number; separated: boolean } | null {
  const foldedLocal = fold(local)
  const sepTokens = foldedLocal.split(/[._]+/).filter(Boolean)
  const allTokens = foldedLocal.split(/[._-]+/).filter(Boolean)
  const compact = foldedLocal.replace(/[._-]+/g, '')
  if (allTokens.length === 0 || compact.length === 0) return null

  const foldedSpelling = fold(spelling)
  const spaceWords = foldedSpelling
    .split(/\s+/)
    .map((word) => word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''))
    .filter(Boolean)
  const flatWords = foldedSpelling.split(/[\s\-_.,()]+/).filter(Boolean)
  if (flatWords.length === 0) return null

  if (spaceWords.length >= 2) {
    const first = spaceWords[0]!
    const firstFlat = flatWords[0]!
    const firstNoHyphen = first.replaceAll('-', '')
    const last = spaceWords[spaceWords.length - 1]!
    const lastNoHyphen = last.replaceAll('-', '')
    const multiLast = spaceWords.slice(1).join('')
    const multiLastNoHyphen = multiLast.replaceAll('-', '')
    const allJoined = flatWords.join('')
    const firstAndLastJoined = firstNoHyphen + lastNoHyphen

    const firstInitials = new Set<string>([first[0]!])
    if (first.includes('-')) {
      const compound = first
        .split('-')
        .map((part) => part[0] ?? '')
        .join('')
      if (compound.length >= 2) firstInitials.add(compound)
    }

    // Tier 1: full name (in order, reversed, or concatenated)
    if (allTokens.length === flatWords.length && allTokens.every((token, index) => token === flatWords[index])) {
      return { tier: 1, separated: true }
    }
    if (sepTokens.length === 2) {
      const [a, b] = sepTokens as [string, string]
      if (sameNamePart(a, first) && (sameNamePart(b, last) || b.replaceAll('-', '') === multiLastNoHyphen)) {
        return { tier: 1, separated: true }
      }
      if (a.length >= 2 && b.length >= 2 && sameNamePart(a, last) && sameNamePart(b, first)) {
        return { tier: 1, separated: true }
      }
    }
    if (
      allTokens.length === 2 &&
      firstFlat.length >= 2 &&
      last.length >= 2 &&
      allTokens[0] === firstFlat &&
      allTokens[1] === last
    ) {
      return { tier: 1, separated: true }
    }
    if (compact.length >= 4 && (compact === allJoined || compact === firstAndLastJoined)) {
      return { tier: 1, separated: false }
    }

    // Tier 2: first + surname prefix (>= 2 chars), or first initial(s) + full surname (>= 3 chars)
    if (sepTokens.length === 2) {
      const [a, b] = sepTokens as [string, string]
      const bClean = b.replaceAll('-', '')
      if (
        sameNamePart(a, first) &&
        bClean.length >= 2 &&
        (lastNoHyphen.startsWith(bClean) || multiLastNoHyphen.startsWith(bClean))
      ) {
        return { tier: 2, separated: true }
      }
      if (firstInitials.has(a) && lastNoHyphen.length >= 3 && (sameNamePart(b, last) || bClean === multiLastNoHyphen)) {
        return { tier: 2, separated: true }
      }
    }
    if (
      allTokens.length === 2 &&
      allTokens[0] === firstFlat &&
      allTokens[1]!.length >= 2 &&
      lastNoHyphen.startsWith(allTokens[1]!)
    ) {
      return { tier: 2, separated: true }
    }
    if (allTokens.length === 1) {
      if (lastNoHyphen.length >= 3) {
        for (const init of firstInitials) {
          if (compact === init + lastNoHyphen || compact === init + multiLastNoHyphen) {
            return { tier: 2, separated: false }
          }
        }
      }
      if (firstNoHyphen.length >= 3 && compact.startsWith(firstNoHyphen)) {
        const rest = compact.slice(firstNoHyphen.length)
        if (rest.length >= 2 && (lastNoHyphen.startsWith(rest) || multiLastNoHyphen.startsWith(rest))) {
          return { tier: 2, separated: false }
        }
      }
    }

    // Tier 3: first + 1-letter surname initial
    if (sepTokens.length === 2) {
      const [a, b] = sepTokens as [string, string]
      if (sameNamePart(a, first) && b.length === 1 && (lastNoHyphen.startsWith(b) || multiLastNoHyphen.startsWith(b))) {
        return { tier: 3, separated: true }
      }
    }
    if (
      allTokens.length === 2 &&
      allTokens[0] === firstFlat &&
      allTokens[1]!.length === 1 &&
      lastNoHyphen.startsWith(allTokens[1]!)
    ) {
      return { tier: 3, separated: true }
    }
    if (
      allTokens.length === 1 &&
      firstNoHyphen.length >= 3 &&
      compact.length === firstNoHyphen.length + 1 &&
      compact.startsWith(firstNoHyphen) &&
      (lastNoHyphen.startsWith(compact.slice(-1)) || multiLastNoHyphen.startsWith(compact.slice(-1)))
    ) {
      return { tier: 3, separated: false }
    }

    // Tier 4: first name only (requires matching org domain at caller level)
    if (sepTokens.length === 1 && foldedLocal.length >= 3 && sameNamePart(foldedLocal, first)) {
      return { tier: 4, separated: false }
    }
    return null
  }

  // Single-word name/alias (e.g. a nickname listed on a profile): Tier 4, org-gated
  if (sepTokens.length === 1 && foldedLocal.length >= 3 && sameNamePart(foldedLocal, spaceWords[0]!)) {
    return { tier: 4, separated: false }
  }
  return null
}

function orgAffinityOf(
  candidate: Pick<EmailPersonCandidate, 'currentOrgs' | 'pastOrgs'>,
  domainOrgKeys: ReadonlySet<string>,
): number {
  if (domainOrgKeys.size === 0) return 0
  if (candidate.currentOrgs.some((org) => domainOrgKeys.has(orgNameKey(org)))) return 2
  if (candidate.pastOrgs.some((org) => domainOrgKeys.has(orgNameKey(org)))) return 1
  if (candidate.currentOrgs.length === 0 && candidate.pastOrgs.length === 0) return 0
  return -1
}

/**
 * Find existing person candidates that plausibly own an email address, filtered by org-affinity
 * guardrails so partial/first-name addresses never match across unrelated companies.
 */
export function matchEmailCandidates(
  rawEmail: string,
  people: readonly EmailPersonCandidate[],
  orgDomains: ReadonlyMap<string, string[]>,
): EmailSuggestionMatch[] {
  const parsed = parseEmailParts(rawEmail)
  if (!parsed || isAutomatedLocal(parsed.local)) return []

  // Tier 0: exact email already recorded on a profile (cleans up older captures after an email is saved).
  const exact = people.filter((person) => person.emails.includes(parsed.normalized))
  if (exact.length > 0) {
    const domainOrgKeys = new Set(orgsForDomain(parsed.domain, orgDomains).map(orgNameKey).filter(Boolean))
    return exact.map((candidate) => ({
      candidate,
      tier: 0,
      orgAffinity: orgAffinityOf(candidate, domainOrgKeys),
    }))
  }

  const domainOrgs = orgsForDomain(parsed.domain, orgDomains)
  const domainOrgKeys = new Set(domainOrgs.map(orgNameKey).filter(Boolean))

  const matches: EmailSuggestionMatch[] = []
  for (const candidate of people) {
    let best: { tier: number; separated: boolean } | null = null
    for (const spelling of [candidate.value, ...candidate.aliases]) {
      const hit = matchLocalToSpelling(parsed.local, spelling)
      if (!hit) continue
      if (!best || hit.tier < best.tier || (hit.tier === best.tier && hit.separated && !best.separated)) {
        best = hit
      }
    }
    if (!best) continue

    const orgAffinity = orgAffinityOf(candidate, domainOrgKeys)
    // Guardrails against cross-company false positives:
    // - Tier 1 (full name): allowed even across orgs (people change jobs); current org still wins ties.
    // - Tier 2 (first + surname prefix >= 2 or initial + surname): disallow when domain belongs to another org.
    // - Tier 3 (first + 1-letter initial): require matching org, or separated form (`sam.b`) when domain is unclaimed.
    // - Tier 4 (bare first name): require matching org (current or past).
    if (best.tier === 2 && orgAffinity < 0) continue
    if (best.tier === 3 && (orgAffinity < 0 || (!best.separated && orgAffinity < 1))) continue
    if (best.tier === 4 && orgAffinity < 1) continue

    matches.push({ candidate, tier: best.tier, orgAffinity })
  }

  return matches
}

const NAME_PART_RE = /^[a-z]+(?:-[a-z]+)*$/

function titleCasePart(part: string): string {
  return part
    .split('-')
    .map((segment) => (segment ? segment[0]!.toUpperCase() + segment.slice(1) : ''))
    .join('-')
}

/**
 * When no existing person matches an email, infer a new-person draft only if the local-part clearly
 * contains a full `first.last` name (alphabetic tokens of length >= 2, no role/automated words).
 */
export function inferPersonFromEmail(
  rawEmail: string,
  orgDomains: ReadonlyMap<string, string[]>,
): EmailPersonDraft | undefined {
  const parsed = parseEmailParts(rawEmail)
  if (!parsed || isAutomatedLocal(parsed.local)) return undefined

  const parts = parsed.local.split(/[._]+/).filter(Boolean)
  if (parts.length < 2 || parts.length > 3) return undefined
  if (parts.some((part) => part.length < 2 || !NAME_PART_RE.test(part))) return undefined
  if (
    parts.some((part) => {
      if (AUTOMATED_OR_ROLE_TOKENS.has(part)) return true
      return part.split('-').some((sub) => AUTOMATED_OR_ROLE_TOKENS.has(sub))
    })
  ) {
    return undefined
  }

  const name = parts.map(titleCasePart).join(' ')
  const domainOrgs = orgsForDomain(parsed.domain, orgDomains)
  const org = domainOrgs.length === 1 ? domainOrgs[0] : undefined
  return {
    name,
    email: parsed.normalized,
    emailKind: isPersonalEmailDomain(parsed.domain) ? 'personal' : 'business',
    ...(org ? { org } : {}),
  }
}
