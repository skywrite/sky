---
created: 2026-12-28
updated: 2026-12-28
---

# Datasets

A dataset gives people, agents and Apps one ID for a table of records.
The ID survives a transfer of ownership.
The owner of Sky can always read, edit, recover and reassign a table.
Open **Datasets → New Dataset** to create a table, import a CSV copy or connect a notebook CSV in place.
A connected CSV is live. Changes go back to that same file.
Tracking metrics appear automatically, including archived metrics.

## Where things live

| Resource | Storage |
| --- | --- |
| Table definition for a created or connected dataset | `DIR_BASE/datasets/<id>.md` |
| Created or copied CSV | `DIR_BASE/data/datasets/<id>.csv` |
| Connected CSV | Its existing location under `DIR_BASE/data/` |
| SQLite | `DIR_USER_DATA/datasets/<id>.sqlite` or `DIR_STATE/datasets/<id>.sqlite` |
| Registration, grant versions, change history and operation receipts | `DIR_STATE/datasets/` |
| Tracking | The [Tracking store](../../tracking/docs/README.md) and its existing records |

Both SQLite choices survive agent removal.
A database used for an agent's working state can stay outside the notebook and the agent's VM.
Keep the matching state directory with the data when moving Sky.
The Markdown file is a readable description generated from the registration.
Only the host registration determines the storage location and authority.
Editing a Markdown file cannot redirect an existing grant to a different source.

## Access and changes

**Settings → Resources → Datasets** on an agent controls creation separately from access to existing tables.
Checking a table shares its full history.
For each kind of edit the owner can choose Off, Ask each time or Allow.
A newly created table belongs to its creator. An agent that owns a table can edit its records and add columns.
**Datasets → Access** can transfer that authority or return it to the person.
Tracking keeps its native definition and ownership.

Agent requests go through the broker with the current host registration, including reads made for an agent's App.
A replacement with the same name has a different registration.
The registration lock precedes the catalog lock. The catalog lock precedes a provider's write lock.
A review in Needs You captures the exact proposal, the grant version and the source revision.
Execution checks them again after approval. A revoked and reissued grant invalidates older approvals.

Each change has a caller-scoped operation ID.
Sky reserves it before writing and records the receipt after the provider and journal finish.
An interrupted write without a receipt requires checking the source and history before another attempt.
History can undo the latest edit while its resulting revision still matches.
Tracking also checks its native receipt. The journal retains a previous CSV image or the inverse SQLite change.

## Provider boundary

`providers/source.ts` defines the typed snapshot and mutation contract.
Row keys belong to a revision. Page through the same revision to avoid mixing records from different snapshots.
The current providers read the complete table into memory. Filters and aggregates run before pagination.
An empty observation is missing data. The number zero participates in counts and averages.
SQL supports a restricted SELECT over one virtual table named `records`.
Sky translates it into the same checked operations as the structured query tools.

For another backend, keep locators and credentials on the host.
Implement typed reads, revision checks, supported changes and recovery at the provider boundary.
A remote provider can push filters and aggregates down while preserving the same row, null and paging semantics.
Sky currently supports CSV, managed SQLite tables and Tracking.

## Apps and Views

`render_view` and `save_app` accept a `datasets` object that maps names to queries or aggregates.
For example, a dashboard can show recent trips alongside total distance across all trips and a separate target.

```json
{
  "datasets": {
    "trips": { "id": "atlas", "op": "query", "sort": "day", "descending": true, "limit": 10 },
    "distance": { "id": "atlas", "op": "aggregate", "fn": "sum", "column": "km" },
    "target": { "id": "goals", "op": "query", "columns": ["km"] }
  }
}
```

Each name has its own `rows`, `matched`, optional `next` and `revision`.
Use `data.datasets.trips.rows` and `data.datasets.distance.rows[0].value` in the example above.
The single `dataset` field still supplies `data.dataset`.
Named results share the dataset page byte budget. Select the columns needed or aggregate larger histories.

Inline Views show a snapshot. Saved Apps rerun each query on open and refresh. Omit `revision` to follow changes.
The host checks each read under the same caller's current permissions and withholds the whole view if a read fails.
An agent's inline snapshot carries no queries into owner Chat. Use `save_app` for a live agent dashboard.
The sandbox receives values only. It has no database or broker handle.
