/**
 * A name or email in a people field that the notebook has no profile for: adds a new person
 * through the People page's own save, or saves a confirmed email onto an existing profile.
 */

import { blankProfile } from '../../../service/handler/people/types.ts'
import { clearSuggestionCache, type EmailPersonDraft, rememberResolution, type Resolved } from './complete.ts'

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

/** Why a person was not added, in words for the row; `exists` when a profile already has the name. */
export class AddPersonError extends Error {
  constructor(
    message: string,
    readonly exists = false,
  ) {
    super(message)
  }
}

/** Whether a chip is a bare email address. */
export function isEmailChip(value: string): boolean {
  return EMAIL_RE.test(value.trim())
}

/** Whether a chip can become a person: an address is how to reach someone, not their name. */
export function canAddPerson(name: string): boolean {
  return name.trim().length > 0 && !name.includes('@')
}

async function postPerson(payload: Record<string, unknown>, name: string): Promise<Resolved> {
  let response: Response
  try {
    response = await fetch('/people/_api/profile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  } catch {
    throw new AddPersonError('Sky could not be reached. Try again.')
  }
  const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string }
  // The save refuses a second profile under one name unless it is confirmed to be someone else
  if (response.status === 409) throw new AddPersonError('A profile with that name is already in People.', true)
  if (!response.ok || !body.id) throw new AddPersonError(body.message ?? 'The request could not be completed.')
  const resolved: Resolved = { type: 'person', path: body.id }
  rememberResolution(name, resolved)
  clearSuggestionCache()
  return resolved
}

/** Adds the person and answers where the name now points. */
export async function addPerson(name: string): Promise<Resolved> {
  return postPerson({ ...blankProfile('person'), name }, name)
}

/** Adds a new person inferred from an unmatched email address, with their email and inferred org. */
export async function addPersonFromEmail(draft: EmailPersonDraft): Promise<Resolved> {
  return postPerson(
    {
      ...blankProfile('person'),
      name: draft.name,
      emailPersonal: draft.emailKind === 'personal' ? [draft.email] : [],
      emailBusiness: draft.emailKind === 'business' ? [draft.email] : [],
      current: draft.org ? [{ name: draft.org }] : [],
    },
    draft.name,
  )
}

/** Appends a confirmed email address to an existing person's profile. */
export async function addEmailToPerson(id: string, email: string): Promise<void> {
  let response: Response
  try {
    response = await fetch('/people/_api/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, email }),
    })
  } catch {
    throw new AddPersonError('Sky could not be reached. Try again.')
  }
  const body = (await response.json().catch(() => ({}))) as { message?: string }
  if (!response.ok) throw new AddPersonError(body.message ?? 'The request could not be completed.')
  clearSuggestionCache()
}
