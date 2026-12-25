import type { OrganizationDraft, OrganizationRequest } from '#commands/all/org/lib/document.ts'
import { orgNameKey } from '#commands/all/org/lib/name.ts'
import type { LinkedInImportHost } from '#lib/linkedin/types.ts'
import { linkedInUrl } from '#lib/linkedin/types.ts'
import type { BusinessCardScanner, CardPhotoSide } from '#lib/people/businessCard.ts'
import type { SocialImportHost, SocialNetwork } from '#lib/social/types.ts'
import type { DecisionModel } from '#shared/ai/decisions.ts'
import type { Canvas } from '#shared/models/Canvas/mod.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { Scores } from '../vocabulary/mod.ts'
import type { InterpretGroup } from './groupAssistant.ts'
import type { GroupConnectionsModel } from './groupConnections.ts'
import type { GroupTitleModel } from './groupTitle.ts'

export type ProfileType = 'person' | 'org'
export type OrgKind = 'company' | 'nonprofit' | 'government' | 'unknown'

/** An unfiled organization stays editable until the person is saved. */
export interface OrganizationChoice {
  name: string
  id?: string
  slug?: string
  linkedin?: string
  create?: boolean
}

export interface ProfileFields {
  type: ProfileType
  name: string
  aliases: string[]
  title: string
  location: string
  emailPersonal: string[]
  emailBusiness: string[]
  /** Only loaded with the full profile. Omit on save to leave existing tags untouched. */
  tags?: string[]
  /** Omit on save to preserve memberships. */
  groups?: string[]
  phonePersonal: string[]
  phoneBusiness: string[]
  sites: string[]
  met: string
  current: OrganizationChoice[]
  past: OrganizationChoice[]
  kind: OrgKind
  sector: string
}

export interface ProfileSummary extends ProfileFields {
  /** Notebook-relative filename, including its extension; used by the editor. */
  id: string
  /** How the location reads: Burlington, VT, USA. Text from before places reads as written. */
  locationLabel: string
  /** The saved place the location links to; empty when it names none. */
  locationRef: string
  /** Public route, independent of the notebook folder hierarchy. */
  slug: string
  score: number
  lastInteraction?: string
}

export interface ProfileActivity {
  path: string
  label: string
  date?: string
  via: string
}

export interface ProfileCardAttachment {
  file: string
  label: string
  url: string
}

export interface ProfilePhoto {
  /** Stable unique key across documents (`<docPath>::<file>`). */
  id: string
  /** Attachment filename as listed in `attachments[].file`. */
  file: string
  /** Notebook-relative path of the owning document. */
  docPath: string
  /** Human-readable title of the owning document. */
  docTitle: string
  /** Owning document date (`YYYY-MM-DD`), when available. */
  docDate?: string
  /** Capture date (`YYYY-MM-DD`) from filename prefix or owning document date. */
  date?: string
  kind: 'photo' | 'video'
  caption: string
  rel: string[]
  /** Saved place reference (`places/...`) tagged on the attachment or document, if any. */
  placeRef?: string
  /** Human-readable place name (e.g. `Burlington, VT, USA`). */
  placeLabel?: string
}

export interface ProfileDetail extends ProfileSummary {
  revision: string
  /** Unlinked affiliations whose organization files are being prepared or need a retry. */
  organizationLookups?: { name: string; error?: string }[]
  html: string
  tags: string[]
  activity: ProfileActivity[]
  photos: ProfilePhoto[]
  people: ProfileSummary[]
  cards: ProfileCardAttachment[]
  /** Other spellings of the name that other files still use */
  spellings: SpellingUse[]
  /** Where the profile's file would go to carry its current name, when it does not yet */
  renameFile?: string
}

/** Another spelling of a profile's name, and how many other files still use it. */
export interface SpellingUse {
  name: string
  files: number
}

export interface ReferenceFile {
  /** Notebook-relative file */
  id: string
  label: string
  /** Where it lives: meetings, messages, ai-chats, people… */
  kind: string
  date?: string
  /** Its content hash when previewed; the update writes only an unchanged file */
  revision: string
  /** `path` changes count how many times the file writes out the old path */
  changes: Array<{ field: string; before: string; after: string; count?: number }>
}

export interface ReferencePreview {
  /** The name the files will use */
  name: string
  /** The profile's file, renamed to carry that name */
  file?: { from: string; to: string }
  files: ReferenceFile[]
  skipped: Array<{ id: string; label: string; reason: string }>
}

export interface ReferenceResult {
  updated: number
  /** The profile's file after the rename */
  file?: string
  skipped: Array<{ id: string; label: string; reason: string }>
}

export interface GroupSummary {
  name: string
  org?: string
  memberCount: number
  /** Parent and child profile IDs for small directory previews. */
  hierarchy?: [string, string][]
}

export interface GroupDetail extends GroupSummary {
  revision: string
  canvas: Canvas
  legacyCanvas?: boolean
  canvasError?: string
  id?: string
  html: string
  conflict?: boolean
  members: ProfileSummary[]
}

function groupSegment(name: string): string {
  // A literal dot segment in a URL would navigate out of the group.
  const slug = name === '.' || name === '..' || name.startsWith('~') ? '~' + name : name
  return encodeURIComponent(slug)
}

export function groupHref(name: string): string {
  return '/groups/' + groupSegment(name)
}

export const newGroupHref = '/groups/~new'

export interface PeopleIndex {
  ownerId?: string
  groups: GroupSummary[]
  people: ProfileSummary[]
  orgs: ProfileSummary[]
  linkedInAvailable: boolean
  socialNetworks: Record<SocialNetwork, boolean>
  cardScanAvailable: boolean
}

export function companyLink(value: string): string | null {
  try {
    return linkedInUrl(value, 'org').toLowerCase()
  } catch {
    return null
  }
}

type OrganizationIdentity = Pick<ProfileSummary, 'id' | 'name' | 'aliases' | 'sites'>

export function organizationMatches<T extends OrganizationIdentity>(choice: OrganizationChoice, orgs: T[]): T[] {
  if (choice.id) return orgs.filter((org) => org.id === choice.id)
  const url = choice.linkedin ? companyLink(choice.linkedin) : null
  if (url) {
    const matches = orgs.filter((org) => org.sites.some((site) => companyLink(site) === url))
    if (matches.length) return matches
  }
  if (choice.create) return []
  const name = orgNameKey(choice.name)
  return orgs.filter((org) => [org.name, ...org.aliases].some((alias) => orgNameKey(alias) === name))
}

export interface SaveProfile extends ProfileFields {
  id?: string
  revision?: string
  /** Initial notes; existing prose is edited separately or appended with a revision. */
  notes?: string
  allowNamesake?: boolean
  /** Staged business card photos to attach when creating this person. */
  cardPhotos?: Array<{ id: string; side: CardPhotoSide }>
}

export interface PeopleOptions {
  owner?: () => Promise<string | undefined>
  interpretGroup?: InterpretGroup
  groupTitleModel?: GroupTitleModel
  groupConnectionsModel?: GroupConnectionsModel
  groupDecisionModel?: () => DecisionModel | null
  peopleDir: string
  orgsDir: string
  stateDir: string
  /** Entity files root (`DIR_FILES`, `<userDataDir>/files`) for saving and serving person attachments such as business cards. */
  filesRoot?: string
  now?: () => ZonedDateTime
  linkedIn?: LinkedInImportHost
  social?: SocialImportHost
  /** Override vision extraction for business cards in tests. */
  scanBusinessCard?: BusinessCardScanner
  scores?: () => Pick<Scores, 'people' | 'orgs'>
  /** Looks a new organization up as org:new does; org:new's own lookup when absent */
  draftOrganization?: (request: OrganizationRequest) => Promise<OrganizationDraft>
  /**
   * Saves the place a location's text names, found on Google Maps, and gives its reference; null
   * when Google Maps is not set up. Absent, text that names no saved place is refused.
   */
  addPlace?: (text: string) => Promise<string | null>
}

export class ProfileError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 | 503 = 400,
  ) {
    super(message)
  }
}

export const blankProfile = (type: ProfileType): ProfileFields => ({
  type,
  name: '',
  aliases: [],
  title: '',
  location: '',
  emailPersonal: [],
  emailBusiness: [],
  phonePersonal: [],
  phoneBusiness: [],
  sites: [],
  met: '',
  current: [],
  past: [],
  kind: 'unknown',
  sector: '',
})

export function profileHref(profile: { type: ProfileType; slug: string }): string {
  return `/${profile.type === 'person' ? 'people' : 'orgs'}/${encodeURIComponent(profile.slug)}`
}
