import { join } from 'node:path'
import { notebookRoots, type NotebookRoots } from '#config'
import { AboutMeDocument } from '#shared/models/AboutMe/mod.ts'
import {
  type OwnerEntry,
  OwnerNotebook,
  type OwnerSnapshot,
  OwnerUnavailable,
} from '#shared/models/Markdown/Store/owner.ts'
import { requestBroker } from './broker/client.ts'
import { managedGuest, managedGuestInstallation } from './managedGuest.ts'
import { notebookView, ownerFiles } from './notebookProtocol.ts'

/** A broker response is one complete notebook projection, with no replica in the agent's writable roots. */
export function brokerOwnerNotebook(roots: NotebookRoots, request: typeof requestBroker): OwnerNotebook {
  return new OwnerNotebook(roots, async () => {
    // An offline owner cannot hold up an agent turn for the ordinary long-running broker timeout.
    const result = await request({ op: 'notebook.snapshot' }, AbortSignal.timeout(2500))
    if (!result.ok) throw new OwnerUnavailable()
    return new Map(Object.entries(notebookView.parse(result.notebook)))
  })
}

/** Until VMs have a trusted mount, their only source is the registration-bound host broker. */
export function createOwnerNotebook(roots = notebookRoots('owner')): OwnerNotebook {
  if (!managedGuestInstallation()) return new OwnerNotebook(roots)
  return brokerOwnerNotebook(roots, async (input, signal) => {
    if (!managedGuest()) throw new OwnerUnavailable()
    return requestBroker(input, signal)
  })
}

export type OwnerDocument = OwnerEntry & { path: string }
export interface OwnerDocuments {
  scope: 'owner'
  /** Derived exclusively from the shared owner profile. Never the agent's display name. */
  name: string | null
  about: OwnerDocument
  soul: OwnerDocument
}

function read(snapshot: OwnerSnapshot | undefined, path: string): OwnerDocument {
  if (!snapshot) return { path, status: 'unavailable' }
  const absolute = join(snapshot.baseDir, path)
  const file = snapshot.files.get(absolute)
  return file
    ? { path, status: 'available', content: file.content }
    : { path, status: snapshot.absences.get(absolute) ?? 'missing' }
}

/**
 * Call once per turn. Only available documents carry text. Content describes a person or
 * their preferences and confers no authority. The host checks permissions on every operation.
 */
export async function readOwnerDocuments(notebook = createOwnerNotebook()): Promise<OwnerDocuments> {
  const snapshot = await notebook.snapshot().catch(() => undefined)
  const about = read(snapshot, ownerFiles.about)
  const soul = read(snapshot, ownerFiles.soul)
  let name: string | null = null
  if (about.status === 'available') {
    try {
      name = AboutMeDocument.fromMarkdown(about.content).fullName.trim() || null
    } catch {
      // A malformed profile can still be read without inferring a name.
    }
  }
  return { scope: 'owner', name, about, soul }
}
