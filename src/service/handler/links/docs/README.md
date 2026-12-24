---
created: 2026-09-06
updated: 2026-12-16
---

# Links between notebook records

`links/` owns the picker shared by imports and a document's `rel` property.
The client lives in `web/client/links/links.tsx` and uses the existing modal,
phone drawer, colors and typography. Links stay as ordinary YAML references.
Saved links show the primary name or title with a small type icon beside it.
Dates, participants and branch details remain available in the picker.

Place identities, geographic records and repair are owned by
[the places library](../../../../lib/places/docs/README.md). Place selections
save canonical refs and display geographic context beside duplicate names.
Country search also includes unsaved countries. `POST /choose` creates a
selected country once; searches and `/resolve` never create files. Imports
use the same creation boundary when validating an explicit selection.

Record previews follow the
[shared HTML selection rule](../../../../web/docs/README.md#text-selection-and-rendered-html).

## Choosing a record

`GET /docs/_api/links` searches the existing markdown index by title,
aliases, summary, people, tags, date and path. Direct name or alias matches
on people, groups, orgs and projects lead. Within these, exact matches precede
prefixes, word prefixes and substrings. Equally good matches follow the
notebook's interaction score, as global search, front matter completions
and meeting invites do, then the latest direct contact. Projects have no
score, so saved link frequency orders them. A person's row shows their
last direct contact, not the profile's edit date.
Place names and aliases precede equally strong record title matches.
Newer records come first within each relevance tier.
Contextual matches come last. A meeting's filename or
participant is context, not an alternate name receiving the entity boost.
Every search term must match, so adding a topic still brings specific
records forward. The person appears once under their canonical name,
whichever alias found them.

Type checkboxes combine inclusively; repeated `kind` parameters (or a
comma-separated value) select any of those types. All types clears that
selection, as does unchecking the last type. Search, date and self-exclusion
still apply before pagination; each page has forty records. Date filtering
appears for time records and clears when a person, group, org or project joins the
selection. Pending link choices survive filtering and pagination.

Empty search suggests up to six people, groups, orgs and projects before recent
records, taking the best of each type in turn: people and orgs by
interaction score, groups and projects by link frequency. A score and a link count
share no scale, so neither type crowds out the others. The owner named in
About Me is never suggested; a search still finds them. A selection
containing only those entity types suggests every scored or linked entity
of those types. Link counts are
distinct source records with a saved `rel`, deduplicated across aliases and
limited to the permitted roots. Self-links and membership in the containing
project do not count. These are saved relationships, including automatic ones,
not click history. Frequency is cached by store version, roots and available
targets, so saved edits and newly available project folders refresh it.
With no history the normal recent-record list remains available, grouped by
notebook date. Search errors remain visible.

Videos, meetings, messages, journals and saved chats receive specific type
labels. A chat branch is its own record, showing its parent title and turn.
The index includes descendants at every depth. Preview reads the chosen
record in the picker; opening the full record uses a separate tab.

Time records use the same references as VS Code:
`2026-01-27/actions/videos/Loom_Atlas`. These resolve through the notebook
store regardless of the week-folder layout. Names and project references
retain their existing forms. `/resolve` supplies readable labels for saved
values, including older spellings that resolve to the same file.

## During an import

`POST /import/:id/links` records explicit selections on the persisted job.
It is available before Start and while running or reviewing. A `links` SSE
event keeps the open page current. Selecting a record does not feed it to
transcript analysis or alter the write-up.

Selections and the filing handoff serialize per job. Once the command has
written its result, the latest selections merge into `rel`; extracted
relations remain. Retries deduplicate by resolved target. A failed link save
leaves the filed result available with a retry action, without rerunning
the command. That job stays across cleanup and restart until its links save.
After filing, the document's normal editable Details section
provides the same picker.

The writer validates notebook boundaries, resolves filesystem aliases,
preserves other YAML properties and the exact markdown body, and uses the
editor's version check. The index is updated after saving so the earlier
record's Linked From section reflects the new connection immediately.

## Verification

`catalog_test.ts` covers name/title relevance, contextual matching,
filters, score ranking and suggestions. `links_test.ts` covers aliases,
the route's scores, ranking before pagination, branches,
reference resolution, metadata preservation, backlinks, validation, resume
and a selection racing filing. `../http-links-e2e_test.ts` exercises person
search order on desktop and phone, keyboard selection by alias, a video
import before Start, a branch added during review, reload and previews.

## Notes

- [2026-10-01 — namesakes rank by interaction score](2026-10-01-namesakes-rank-by-interaction-score.md)
- [2026-09-07 — names before incidental matches](2026-09-07-names-before-incidental-matches.md)
- [2026-09-06 — links across an import](2026-09-06-links-across-an-import.md)
