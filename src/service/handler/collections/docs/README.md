---
created: 2026-12-17
updated: 2026-12-25
---

# Collections

A collection saves a search and any manual additions and exclusions.
The Markdown file in `collections/` stores its name, filters, match mode and relative paths in YAML.
Its body holds the description.
Renaming keeps the original filename and moving the definition to Trash leaves every source intact.

## What matches

While the owner types, Sky previews a local text search.
After a short pause Sky turns a plain topic such as “all Atlas” into a local GraphQL query across document types.
Each word must occur in the filename, project, metadata values, body, transcript or enabled attachment text.
A matching series alone cannot narrow this search. Each branch of a refinement must retain the original topic.

For more specific requests and follow-ups the fast model proposes a GraphQL query against the notebook schema.
It receives the request and its follow-ups, today's date, schema vocabulary and up to twelve ranked hints.
The local catalog matches names and aliases, using people, organization and tag scores to break close ties.
Hints contain opaque keys, kinds, counts and matching request terms.
Only Sky resolves keys to notebook labels, before validating the query.
Documents, unrelated searches, manual selections and recipients stay local.
Suggestions from a project or agent brief require explicit selection.
The builder runs ChatEngine with the fast query model and an empty tool set.
Each follow-up replays the owner's requests and validated query proposals, with resolved aliases masked again.
A failed initial interpretation leaves the literal search available.
A failed refinement keeps the previous results visible and blocks saving until retry or undo.

The builder keeps earlier searches in memory so restoring a reviewed query makes no model call.
Manual inclusions, exclusions and file options remain independent of that history.
After reopening a saved collection, only the final query is available.
Reconstructing an earlier search from the saved wording requires an explicit request.
See [interactive objects in conversations](../../../../web/docs/README.md#interactive-objects-in-conversations).

Each notebook query rule stores the original request and the validated GraphQL in the collection's Markdown file.
Preview, refresh, access review and delivery use the same DomainCollection executor as notebook queries.
They never ask the model to reinterpret a saved grant.
A rolling `recent` window moves with the calendar, while explicit date bounds stay fixed.

The executor accepts only read-only selections of document paths.
Each root must be complete, since silently dropping constraints or paginating could change access.
Multiple roots form a union, including aliases of the same root.
Collections intersects those paths with the readable catalog before applying manual choices and recipient permissions.
Result pagination only limits the preview.

For a named recurring meeting, `meetings(where: {series: "Atlas Weekly"})` checks the series, heading, context,
hierarchical tags and filename, accounting for punctuation and singular or plural names.
A body mention or a shared attendee cannot establish membership.
Existing manual series filters keep their exact labels so a software update cannot widen a live grant.
The collection catalog also supplies attached transcripts to `bodyContains` for meetings, videos and documents.
The resolver only sees attachments that passed the catalog's file checks.

Meeting and video attachments ending in `.vtt`, `.srt` or `.txt` are treated as transcripts.
A transcript match returns the meeting, even when the text also appears in the meeting notes.
Review the filenames before sharing.
A missing attachment, a symbolic link or a transcript larger than 16 MiB is flagged and omitted.
Sky never scans neighboring files to find a transcript or recording.

Searching inside other supported attachments is opt-in per definition.
This preserves membership for existing live grants.
The reader can extract text without enabling file search, and enabling search never grants the original file.
Extraction reports unreadable pages, missing text, omitted ranges and incomplete Word coverage.
It does not perform OCR or recalculate spreadsheets.

## Evidence and projects

The collection filename supplies its stable ID.
A source ID derives from its notebook-relative path, so a move appears as a removal and an addition.
A revision includes the Markdown, metadata and attachment versions.
Review changes compare the latest successful result with the last approved list by source ID and revision.
A failed refresh can display a stale result but cannot approve it or use it for delivery.

Approving a review or copying a citation archives the exact notes, extracted passages and readable original files
under the owner's collection state.
Citations select a source, revision and passage index in that archive.
Inspection marks are separate, revision-specific records and are never inferred from search hits.
Recordings stay live and are never archived.
Guests cannot create an archive of delivered material.

Each project created in the builder owns one initially private collection, identified by the project ID.
An explicit project rule follows the notebook project's stable reference.
Older projects can set up that collection on demand and retain their independent links and pinned histories.
The optional children field lists other collection IDs.
Membership is the union of direct matches, explicit additions and recursively included documents.
Exclusions apply last at each level, so removing a document from a project leaves its source collection intact.
Cycles and missing links invalidate the affected parent.
Its effective sharing revision includes the child revisions, so changing a child definition pauses prior parent grants.
Live additions under an unchanged definition still follow the recipient's existing policy.

An optional plain-language purpose adds a second way to find relevant documents.
Names, links, tags, titles, body mentions and transcripts rank candidates locally.
The [project conversation](../../../../docs/public/topics/workstreams/README.md#starting-from-context) combines a first pass
over selections, ranked matches and recent mentions with Chat retrieval and follow-up research.
A Chat result is a candidate. The catalog resolves its current text and checks exclusions before returning an excerpt.
It can read supported files attached to selected documents.
Searching the contents of other attached files requires an explicit choice.
An inferred match records the document revision, a reason and a quote verified against the supplied excerpt.
It expires when the document changes and never writes a historical relationship into the notebook.

While the service runs, private collections with a purpose check up to twelve candidates every five minutes.
The first automatic pass considers the 48 highest ranked historical candidates across batches.
New or changed revisions remain eligible even if they rank below that set.
Manual checks can continue further into the backlog.
The owner cache keys each decision by purpose, file search setting and document revision.
Automatic checks skip inactive projects and collections with grants, including grants through an ancestor.
The save checks grants and the definition revision again under the collection lock.
An explicit edit to a shared collection follows the normal access review.

A project reads the approved lists, gaps and changes.
Removing a link leaves the collection, other links, permissions and original documents intact.
Project membership and group membership never grant access.
Collections supply evidence, while decisions and outcomes belong to the project.

## Access

Permissions live under `state/collections/` in the data directory, separate from the editable definitions.
Each grant identifies one recipient, the collection revision, the policy for new matches and playback permission.
The final share verifies the reviewed selection against current document content and attachment versions.
Editing a definition outside Sky pauses its grants until the owner reviews and shares it again.

- **Current documents only** limits membership to the paths approved when sharing.
- **Ask before sharing additions** keeps new matches private until the owner approves them.
- **Share new matches automatically** includes future matches under the reviewed rules.

Before saving a rule edit that expands access, the owner reviews the affected grants and the newly visible items.
Changing a live rule also requires review when it currently adds no results.
The server recomputes that comparison at save time and rejects stale confirmations.

All three modes follow revisions of approved documents and selected files.
Pinning evidence for a fixed review does not freeze a recipient's live copy.
The owner can withhold documents and individual transcripts or recordings.
Other original files require explicit selection by source and filename.
Text embedded in the shared document remains visible when a separate file is withheld.
A document that leaves the collection loses that grant.
Access across overlapping grants is cumulative, including playback permission.
The same projection determines the invitation, agent delivery and remaining access when another grant is revoked.
The owner retains the grant and delivery history, including titles and revisions.

## Connections

The owner needs Tailscale Serve configured for the loopback Sky service.
The recipient needs access to this device under the invited Tailscale login.
Sky returns a link for the owner to send.
The same login can use that link for all its current grants.

Only the read-only invitation route runs before the normal owner check.
It requires the device's own tailnet hostname, the login provided by Serve and the opaque invitation identifier.
Keep Sky bound to loopback and preserve the Serve identity header boundary.
The invitation renders escaped text and extracted passages, offers approved originals and checks each recording read.

## Agents

Both installations need Collections support.
The owner uses the [agent's verified port](../../../../lib/agents/docs/README.md) and initiates the exchange.
Sky retries every 30 seconds while running and also whenever the owner changes access.
A stopped agent receives changes the next time both services are available.

The guest writes one searchable Markdown entry in `library/Shared/` per source, including approved extracted text.
Approved originals and transcript bytes go under the corresponding attachments directory.
The owner rechecks the grants before sending and tracks which reviewed versions were acknowledged.
A local delivery index tracks versions, incomplete extraction and file fingerprints.
Agent chat and private drafts can page through unchanged deliveries beyond their initial search excerpts.
Every range read verifies the managed source and revision.
An independent draft check gets the same evidence and the runner checks it again before applying a result.
Shared content confers no permission to send, publish or execute instructions.

Recordings stay with the owner.
When enabled, a playback link in the guest names an opaque key.
The owner polls the guest for requested byte ranges, checks the grant and reads up to 1 MiB at a time.
The guest never needs a route to the owner's filesystem or a mounted recordings directory.
Playback requires both services to be online.

Revocation blocks further owner reads and removes unchanged managed copies to Trash at the next successful sync.
It cannot retract material someone already saved, modified, quoted or downloaded.
If a local edit prevents an update, move the edited file out of Shared and retry the sync.
