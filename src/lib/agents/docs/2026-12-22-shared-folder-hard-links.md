---
created: 2026-12-22
updated: 2026-12-23
---

# A hard-linked file in an agent's shared folder cannot be saved again

**Symptom.** An agent's day never started.
The service logged `Could not start today. Retrying in 30 seconds. EBADF: bad file descriptor, write` every 30 seconds.
`day.md` existed and could be read, but had no `started:`.

**Cause.** An agent's notebook and data folders are shared from the Mac into its VM.
Sky used to create `day.md` in three steps:

1. Write `day.md.tmp`.
2. Hard-link it to `day.md`, which refuses to replace an existing page.
3. Delete the name `day.md.tmp`.

At step 3, SmolVM acts as if the whole file was deleted, although `day.md` is still there.
From then on the agent can read `day.md` but not save it.

In detail, SmolVM opens the file read-only on the Mac before it deletes a name, and keeps that descriptor.
It then serves the VM's writes with a copy of the same descriptor.
Emptying the file fails with `EINVAL` and writing to it with `EBADF`, while replacing the file still works.
A writable descriptor left from creating the file can hide this until something reads the file.

SmolVM 1.41.1 and 1.45.0 both do this, reported as
[smolvm#2798](https://github.com/smol-machines/smolvm/issues/2798).
The same steps work on the VM's own disk, so a test there does not show the problem.

**Recovery.** Restarting the VM makes existing files writable.
So does dropping its file cache as root, without a restart: `sync; echo 2 > /proc/sys/vm/drop_caches`.
Neither prevents the next file from breaking.

**Fix.** When Sky runs in an agent, `createDayFile` writes `day.md.tmp` and renames it to `day.md`.
No name is deleted, so the file stays writable.
A rename would replace an existing page, so Sky checks the name first, under a lock shared by everyone creating it.
On the Mac it still uses the hard link, which also refuses files created by other programs.

**Rejected.**

- Claiming the name with an empty file and renaming over it: another writer can find the empty page and save into it.
- Making every day write a rename: it changes how the Mac saves each day in order to work around the VM.

**When adding code that runs in an agent,** avoid these in a shared folder:

- Hard-linking a file into place and removing the first name, if the file is later written in place.
- Replacing a file that has a second hard link, if that second name is later written.
- Deleting an open file and writing to it afterwards.

Check guest writes in a shared folder of a throwaway VM.

**2026-12-23, the other places.** Notebook migrations, files written or moved in a chat, renamed people, new memories
and attachments used the same three steps.
They and `createDayFile` now share `linkOrRename` in `lib/nbfs`, which links on the Mac and renames in an agent.
A migration calls `renameIfFree` directly, without a lock: Sky is paused, and its recovery bundle has to stay small.
Browser downloads were never affected, because Sky copies them from the VM's own disk.
