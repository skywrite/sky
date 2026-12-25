---
created: 2026-09-23
updated: 2026-12-24
---

# People, Organizations and Groups

More and the directory tabs link to People, Organizations and Groups at `/people`, `/orgs` and `/groups`.
Profiles use flat name slugs, such as `/people/jane-doe` and `/orgs/atlas`.
Notebook-relative filenames remain the edit/source identifiers, including `.md`;
old profile URLs redirect to the clean route. Local URL reservations under
`stateDir/people/<notebook-hash>` allocate numeric suffixes for namesakes and keep
slugs through name edits and service restarts. Reservations are never reused after
deletion. A unique unchanged document can be followed through a file move; a move
combined with an external edit, or ambiguous identical copies, cannot safely be
identified and receive new routes. This registry stores routing metadata only.
The existing MarkdownStore supplies people, organizations, and backlinks; new
records are immediately published back into that store.

Lists enumerate the complete path index, not the name index, which can hold only
one of several namesakes. Organization matching first uses an explicit record,
then a LinkedIn company URL, then an exact name or alias. People keep their
organizations in `orgs.current` and `orgs.past`, by name, as every notebook
reference is written. Two organizations therefore never share a name: not as a
name, not as an alternate name, and not apart from case, spacing or punctuation
("Atlas Inc" and "Atlas, Inc." are one name). The page refuses a clash when an
organization is created, renamed or given an alternate name, and `org:new` refuses
it too, with no override. If an imported company URL has no match, a unique name or
alias links the person to the existing organization.

A person’s `groups` list holds their current memberships by group name.
Group files in `groups/` carry a unique `name`, an optional `org` and Markdown notes.
The list updates only the selected person when someone joins or leaves.
A group file keeps a group discoverable even with no members. A name on a person also works without a group file.
A name matches across case and spacing differences.
Names are unique across organizations.
Renaming from the canvas preserves the group file's path and updates each member’s `groups` field
and explicit `groups/…` references in `rel` and diagrams. Prose and labels stay unchanged.

Each group has one canvas at `/groups/<encoded name>`.
Canvas and List are two views of the same group. A new group starts as a draft at `/groups/~new`.
The [shared diagram model](../../../../_shared-ts/models/Markdown/docs/README.md#canvas) adds optional geometry and links.
Every member appears even when the group has no file or no diagram data.
Linking to a person, role or project leaves membership unchanged.
Removing a membership through the profile keeps explicit links to that person on the canvas.
Removing a card in the editor removes its connections and placement too.
The editor uses profile IDs internally and writes names or unique aliases.
Older path-based diagrams convert on the next explicit save.

Each dictation update rebuilds the preview from the draft as it was when recording started.
The browser draws provisional cards immediately and resolves exact commands locally.
For unclear speech, Qwen on Cerebras suggests edits while a separate OpenAI review checks the meaning.
Each pass keeps just the newest pending input and runs even during continuous speech.
Replies apply only to the words they heard. A revised phrase invalidates an older interpretation.
An occasional dropped word in a revised list can otherwise remove a member the speaker still wants.
The canvas aligns successive lists, retaining known names in gaps and honoring replacements and explicit removals.
The group canvas also checks spelling during capture, even when a misheard first name matches a real profile.
Only one spelling request runs at a time. Each correction applies to its original words and preserves later speech.
Done stops capture, reuses a matching check, and requests another only if the transcript changed or the check failed.
Voice never submits through the typed composer.

Typed and spoken edits share name resolution.
First-person references resolve through the full name in About Me and a unique People name or alias.
If the match is missing or ambiguous the other members stay on the canvas and Sky asks for the owner's name.
Voice also considers known sound-alike first names so the spelling check cannot silently exclude a profile.
Exact full names and explicit selections win. A single matching member takes precedence over global rank.
When a spoken surname has no match, the decision model can check for a transcription error among first-name matches.
A first-name match alone leaves the new profile in the draft for review.
For other bare names a threefold interaction score lead gives an immediate provisional match.
The name resolver checks the draft title, spoken name, aliases, organization and profiles across the roster.
A likely profile is tentative evidence for resolving other names. It never supports its own selection.
Family context can come from the group title or, for unnamed groups, two other members’ family tags.
Two other members with a shared surname can then corroborate a unique candidate who leads by at least
threefold among exact first names and aliases, even when a sound-alike has more interactions.
It uses Sky's decision model for uncertain choices and only accepts a shortlisted profile at 80% probability or above.
The model receives local labels for candidates. Profile paths, contact fields and note text stay out of its input.
A weak or unavailable answer leaves the ranked fallback or a manual choice.
Changing a match replaces the endpoint and keeps its position and connections.

For a new unnamed group, the Group name task suggests an editable title as soon as there are two members.
It uses the selected members’ names, roles, organizations, groups, tags and links within the roster.
New profiles contribute only their draft names. Reference cards, contact fields and notes stay out of the prompt.
The suggestion belongs to that roster and stays outside undo history and identity decisions.
Otherwise a name inferred from a provisional profile could reinforce that same match.
Naming the group explicitly takes precedence, including while a request is in flight.

With the owner on the canvas, Sky checks selected profiles for explicit family tags or an opening description
such as “My spouse.” The Group connections task sees only the group title and counts of roles in the roster.
It chooses whether to draft direct links, suggest a second parent, or leave the canvas unconnected.
Suggestions follow the roster during dictation. Undo and manual edits take precedence.
Opening a saved group leaves its diagram alone. Arrange can request a suggestion for a group without connections.
The shared branch is drawn from separate parent-to-child connections, one per pair.
It adds no junction card and makes no family claims in profile files.

Save reviews membership changes and any new profiles before writing. Under the People lock the batch checks the
group revision (file and roster), validates the graph and prepares membership edits before writing any file.
Each replacement is atomic individually. A failure partway through reports which profiles were saved.
Saving a canvas for a group known only through memberships creates its group file.

The directory indexes people by path so namesakes count separately and people without recent interactions still appear.
A profile can bring group notes into chat context without loading other profiles.
Chat can retrieve the current roster and group-specific connections on demand with `group_lookup`.
A `groups/Atlas Leads` reference in `rel` links a document to that group explicitly (`aboutGroup`).
`involvesGroup` finds records naming a current member or an unambiguous alias.
A match alone says nothing about the membership at the time of the record.

Search results rank by the existing service person/organization scores, with
alphabetical ties. Without a search, the selected alphabetical or recent ordering
applies. Scores refresh independently of the cached Markdown profile metadata.
Empty Markdown sections and historical heading echoes are hidden at rendering;
the source file stays intact, including its template headings.

Metadata edits patch the YAML document, retaining unknown keys and YAML comments.
Existing Markdown is preserved verbatim. A note goes under one `## Notes` section,
below a `### YYYY-MM-DD` heading for its day, newest day first, so a profile's `##`
headings stay its topics. A person's notes from the create form are their first
note; an organization's About text goes under its name. Writes
require the reviewed content hash, run under a local process lock, and publish
atomically. This lock coordinates these UI writes; external notebook editors do
not participate, so writes also recheck the file before replacement. An edit keeps
the file's spacing after the frontmatter. A field emptied by an edit is left out,
never written as `[]`. An organization keeps one website in `site`, several in
`sites`, never both.

Location is a saved place, chosen in the form's place picker and shown as it reads,
linked to its page in Places. Text that names no saved place is added from Google
Maps when the profile is saved, and refused without Google Maps. The rules live in the
[places README](../../../../lib/places/docs/README.md#where-people-and-organizations-are).

New profiles come from the same code as `person:new` and `org:new`
(`commands/all/person/lib/create.ts`, `commands/all/org/lib/`). A person goes under
`people/<year>/<first two letters>/Name.md` with the command's fields and headings.
The year is the one in Met; a blank Met or `Never` uses the year the person was added.
Namesakes get `-2`, `-3`, compared case-insensitively. No operation overwrites another profile.
Adding an organization directly waits for the `org:new` lookup so the new profile can open.
The lookup uses the website, Wikipedia and a model to prepare the overview and choose
`orgs/<sector>/<subcategory>/Name.md`.

Saving a person resolves existing organizations and writes current and past affiliations by name.
Missing organizations go into a notebook-specific queue under local People state, including any imported company URL.
Only saved requests resume on startup. Other unlinked names in the notebook never trigger research on their own.
Research runs outside the People write lock.
Before publishing a file, Sky takes the lock again and checks for a matching organization and a remaining affiliation.
The link resolves by name, so completion never rewrites a person or invalidates an open editor's revision.
A failed lookup stays on the profile for an explicit retry.

## Updating references

A rename works like one in an IDE. Other files name a person or organization in
their frontmatter: `rel`, `who`, `from`, `to`, `cc`, `org`, and, for an
organization, a person's `orgs`. A profile's other spellings stay
in its `name:` list (`alt` for an organization) until someone removes them, so
references using them still resolve.

When other files still use one of those spellings, the profile says so under its
name, with the count. When the file name no longer matches the name, its details
offer to rename the file. Changing the name in the editor opens the same update.

The update previews every change, grouped by kind, and writes nothing until it is
confirmed. Only the characters of each change are replaced; every other character
of each file stays as it was.
- A name is matched by the profile it resolves to, not by text, so a namesake, a
  bare first name, or a link to a file whose name holds the spelling stays.
- The profile's file takes its current name, as `person:new` and `org:new` name
  files: same folder, a person's letters folder following a new first name, and
  `-2`, `-3` past other files. It moves last.
- Every place a file writes out the old path in full points at the new one: chat
  and summary context records, links. The path must start and end
  whole, so a namesake's `Name-2.md` or another folder's path stays.
- What files say, their sentences, is never edited.
- A file changed after the preview is left alone and listed, and so is a value
  that cannot be edited exactly, such as a list written across lines.
- The profile keeps its page address; the reservation follows the file.

New files name the profile by its current name: auto-linking writes the first
name a file lists, and the model's people list shows each person once.
Person profiles follow the shared [name-order convention](../../../../_shared-ts/models/Person/docs/README.md#name-order)
(`preferred`, optional `legal`, then other names) across the profile page, editor, and saves.

## LinkedIn draft lifecycle

`lib/linkedin` runs in a detached `lib/jobs` worker and uses the
[shared browser task runtime](../../../../lib/browser/docs/README.md#linkedin-person-import).
It honors the selected existing-Brave connection and website sign-ins, with
Sky's persistent browser profile used otherwise. Verification happens in the
visible browser and the task resumes automatically when credential entry ends.
The service only starts, polls, requests cancellation, or records a dismissal,
so a service reload does not kill an import. Job progress, cancellation, and
dismissal files stay in local user-data state, outside the notebook.
The People list offers the latest import until Dismiss or Save records it as dismissed there.
A browser tab's storage is not enough: the notice would come back in every new tab.
The task tab closes before model extraction;
the browser profile and saved sign-ins persist. The HTTP response exposes only progress, the draft, and the dismissal.

The worker reads the selected person's main page content and visible company
links, then asks the configured balanced model for an editable suggestion. Source
text is untrusted evidence; unsupported fields and invented company URLs are
discarded. Missing or ambiguous employment stays incomplete. Browser failures
leave manual entry available; model failures return the name and source URL.
Neither a completed import nor opening its review writes notebook files.
Only Save publishes a person and queues any missing organizations.
Importing never follows connections or crawls other people.

The profile reader uses `RenderedHtml`, with raw HTML and unsafe URL schemes
removed at rendering. Unchanged HTML keeps its nodes through refreshes, preserving
selection. Browser coverage uses an isolated notebook and scripted import host;
an authenticated live LinkedIn session must be exercised separately.

## Social profiles and business card scans

Adding a person opens a three-step wizard (social profile, business card photo, or manual entry) before saving.
LinkedIn imports continue to delegate untouched to `lib/linkedin`.
X and Instagram imports share the same connected-browser runtime through `lib/social` and the host-only
`sky_read_social_profile` operation, grounding extracted fields against the captured profile header and bio.

Business card photos (front and optional back, including iPhone HEIC converted via `sips`) stage under
`DIR_STATE/card-staging` while the configured `vision` model extracts an editable draft (including `phone:`
fields).
If the user keeps the card attached on save, the images are copied into `DIR_FILES` mirroring the created
person's path (`files/people/<year>/<xx>/<Person-Stem>/`) and recorded in the person's `attachments:` frontmatter
as explicit paths relative to `DIR_FILES`, so renaming the person later never breaks the link.
