import type { CalendarGuest, CalendarInvitee, CalendarOrganizers } from './types.ts'

export function isOrganizerEmail(email: string, account: string, organizers?: CalendarOrganizers): boolean {
  const address = email.trim().toLowerCase()
  const from = account.toLowerCase()
  return !!from && (address === from || !!organizers?.[from]?.emails.includes(address))
}

export function isOrganizerInvitee(
  invitee: CalendarInvitee,
  account: string,
  organizers?: CalendarOrganizers,
): boolean {
  if (invitee.selected) return isOrganizerEmail(invitee.selected.email, account, organizers)
  if (/^(i|me|myself)$/i.test(invitee.query.trim()) || isOrganizerEmail(invitee.query, account, organizers)) return true
  const organizer = organizers?.[account.toLowerCase()]
  return !!organizer && invitee.personId === organizer.personId
}

export function meetingGuests(
  guests: CalendarGuest[],
  account: string,
  organizers?: CalendarOrganizers,
): CalendarGuest[] {
  const distinct = new Map<string, CalendarGuest>()
  for (const guest of guests) {
    const email = guest.email.toLowerCase()
    if (!isOrganizerEmail(email, account, organizers)) distinct.set(email, { ...guest, email })
  }
  return [...distinct.values()]
}

export function meetingParticipants(invitees: CalendarInvitee[], account: string, organizers?: CalendarOrganizers) {
  const others = invitees.filter((invitee) => !isOrganizerInvitee(invitee, account, organizers))
  return {
    invitees: others,
    guests: meetingGuests(
      others.flatMap((invitee) => (invitee.selected ? [invitee.selected] : [])),
      account,
      organizers,
    ),
    unresolved: others.filter((invitee) => !invitee.selected).length,
  }
}
