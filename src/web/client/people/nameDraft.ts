import { joinPersonNames, splitPersonNames } from '#shared/models/Person/names.ts'
import { blankProfile, type ProfileFields, type ProfileType } from '../../../service/handler/people/types.ts'

/**
 * Editor draft fields. For people, `name` is the preferred name, `legalName` is
 * the optional legal name (slot 1), and `aliases` holds every other name.
 * For organizations, `legalName` stays blank and `aliases` holds alternate names.
 */
export interface ProfileDraft extends ProfileFields {
  legalName: string
}

/** Pick only editable `ProfileFields` so read-only detail data (`html`, `activity`, `people`, etc.) is never kept or posted back. */
function editableFields(profile: ProfileFields): ProfileFields {
  const org = ({ name, id, linkedin, create }: ProfileFields['current'][number]) => ({
    name,
    ...(id ? { id } : {}),
    ...(linkedin ? { linkedin } : {}),
    ...(create ? { create } : {}),
  })
  return {
    type: profile.type,
    name: profile.name,
    aliases: [...profile.aliases],
    title: profile.title,
    location: profile.location,
    emailPersonal: [...profile.emailPersonal],
    emailBusiness: [...profile.emailBusiness],
    ...(profile.tags !== undefined ? { tags: [...profile.tags] } : {}),
    ...(profile.groups !== undefined ? { groups: [...profile.groups] } : {}),
    phonePersonal: [...profile.phonePersonal],
    phoneBusiness: [...profile.phoneBusiness],
    sites: [...profile.sites],
    met: profile.met,
    current: profile.current.map(org),
    past: profile.past.map(org),
    kind: profile.kind,
    sector: profile.sector,
  }
}

export function blankDraft(type: ProfileType): ProfileDraft {
  return { ...blankProfile(type), legalName: '' }
}

export function draftFromProfile(profile: ProfileFields): ProfileDraft {
  const fields = editableFields(profile)
  if (fields.type !== 'person') return { ...fields, legalName: '' }
  const { preferred, legal, others } = splitPersonNames([fields.name, ...fields.aliases])
  return {
    ...fields,
    name: preferred,
    legalName: legal ?? '',
    aliases: others,
  }
}

/** Merge newly imported or scanned names into a person draft without dropping hand edits. */
export function mergeImportedNames(
  current: Pick<ProfileDraft, 'name' | 'legalName' | 'aliases'>,
  imported: { name: string; aliases: string[] },
): Pick<ProfileDraft, 'name' | 'legalName' | 'aliases'> {
  const preferred = current.name || imported.name
  const rest = [
    ...(current.legalName ? [current.legalName] : []),
    ...current.aliases,
    ...(current.name && imported.name ? [imported.name] : []),
    ...imported.aliases,
  ]
  const split = splitPersonNames([preferred, ...rest])
  return {
    name: split.preferred,
    legalName: split.legal ?? '',
    aliases: split.others,
  }
}

/** Convert an editor draft back to wire `ProfileFields` ordered as `[preferred, legal, ...others]`. */
export function draftToProfileFields(draft: ProfileDraft): ProfileFields {
  const fields = editableFields(draft)
  if (draft.type !== 'person') return fields
  const ordered = joinPersonNames({
    preferred: draft.name,
    legal: draft.legalName,
    others: draft.aliases,
  })
  return {
    ...fields,
    name: ordered[0] ?? draft.name.trim(),
    aliases: ordered.slice(1),
  }
}
