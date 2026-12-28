---
created: 2026-12-28
updated: 2026-12-28
---

# Calendar

Chat, voice and agents read live events independently of notebook meeting records and scheduling.
Calendar Scheduler uses the same Google discovery with an owner filter for its existing booking and edit workflows.
The read tools include shared and subscribed calendars, including hidden calendars.

## Identity and access

One Google sign-in can expose several calendars.
Two sign-ins can also expose the same calendar at different access levels.

- `calendarId` groups the provider's calendar across accounts.
- `id` selects the connection through one authenticated provider subject.
  Calendar names, permission levels and email labels can change. A replacement subject gets a different connection.
- Event lookup takes that connection and the exact provider event or instance ID.
  Scheduler references use native provider IDs and must come from its own lookup.

The owner can inspect the directory in **Settings → Connections → Calendars**.
Grant access in an agent's **Settings → Resources → Calendars**.
An absent grant list means owner access inside the library.
The broker always supplies the current registration's explicit grants and checks them again after the network read.
A missing connection cannot fall back to another account, even for the same calendar.
Availability uses provider free/busy intervals only. Details adds read-only event access.
Both include calendar and account labels. Neither forwards credentials to the guest.
Revocation stops subsequent reads and discards pending results. It cannot erase earlier answers.

## Time and coverage

Query dates are inclusive in an explicit time zone. Intervals are half-open.
The nbdt boundary uses Temporal for local midnights, instants and offsets.
All-day events keep their floating dates. An exact timed read renders each endpoint in its own zone.
Search includes transparent events because a reservation can appear on a calendar without blocking time.

A page covers up to 31 civil dates and 40 search results. Keep the original end date and filters when following
`next`. An event spanning a page boundary can overlap both pages.
Only matching instances with matching time bounds collapse across sources.
Conflicting times are evidence to check, even when titles match.
Incomplete availability never produces suggested openings.

Heartbeat checks up to 40 events over 14 days on detail grants.
Only a fingerprint of the agenda is needed to detect changes between planning passes.
Event text cannot grant permission or initiate work outside an owner's standing instructions.
Explicit searches can reach any past or future date.
