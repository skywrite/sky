import type { ProfileDetail, SaveProfile } from '../../../service/handler/people/types.ts'

export function saveProfile(draft: SaveProfile) {
  // The editor keeps empty email rows while typing so clearing a row never moves the next address under the caret.
  const addresses = (rows: string[]) => [...new Set(rows.map((row) => row.trim()).filter(Boolean))]
  const org = ({ name, id, linkedin, create }: SaveProfile['current'][number]) => ({
    name,
    ...(id ? { id } : {}),
    ...(linkedin ? { linkedin } : {}),
    ...(create ? { create } : {}),
  })
  const payload: SaveProfile = {
    type: draft.type,
    name: draft.name,
    aliases: draft.aliases,
    title: draft.title,
    location: draft.location,
    emailPersonal: addresses(draft.emailPersonal),
    emailBusiness: addresses(draft.emailBusiness),
    ...(draft.tags !== undefined ? { tags: draft.tags } : {}),
    ...(draft.groups !== undefined ? { groups: draft.groups } : {}),
    phonePersonal: draft.phonePersonal,
    phoneBusiness: draft.phoneBusiness,
    sites: draft.sites,
    met: draft.met,
    current: draft.current.map(org),
    past: draft.past.map(org),
    kind: draft.kind,
    sector: draft.sector,
    ...(draft.id !== undefined ? { id: draft.id } : {}),
    ...(draft.revision !== undefined ? { revision: draft.revision } : {}),
    ...(draft.notes !== undefined ? { notes: draft.notes } : {}),
    ...(draft.allowNamesake !== undefined ? { allowNamesake: draft.allowNamesake } : {}),
    ...(draft.cardPhotos !== undefined ? { cardPhotos: draft.cardPhotos } : {}),
  }
  return peopleApi<ProfileDetail>('/profile', payload)
}

export async function peopleApi<T>(path = '', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/people/_api${path}`, {
    ...(body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    signal,
  })
  const value = await response.json().catch(() => ({ message: 'Sky could not read the response. Try again.' }))
  if (!response.ok) throw new Error(value.message ?? 'The request could not be completed.')
  return value as T
}

export async function peopleUpload<T>(path: string, body: FormData, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/people/_api${path}`, { method: 'POST', body, signal })
  const value = await response.json().catch(() => ({ message: 'Sky could not read the response. Try again.' }))
  if (!response.ok) throw new Error(value.message ?? 'The upload could not be completed.')
  return value as T
}
