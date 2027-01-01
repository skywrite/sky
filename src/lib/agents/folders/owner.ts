import { randomUUID } from 'node:crypto'
import { lstat, readdir, realpath, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { missing, readJson, writeJson } from '#lib/jobs/files.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { changed, history, logEvent, now, policy, savePolicy, type Policy } from '../broker/state.ts'
import { AgentError } from '../host.ts'
import type { Roots } from '../runtime.ts'
import { currentPhoto, inventory, rootOf, summarize, verifyRoot, type Grant, type Root } from './files.ts'
import {
  describeChange,
  readOnly,
  selections,
  type FolderCommand,
  type LinkedFolder,
  type Selection,
} from './protocol.ts'

const choose =
  'use framework "AppKit"\nuse scripting additions\n' +
  "set pickerApplication to current application's NSApplication's sharedApplication()\n" +
  "pickerApplication's setActivationPolicy:1\npickerApplication's activateIgnoringOtherApps:true\n" +
  'return POSIX path of (choose folder with prompt "Select a folder to review in Sky. Access starts only when you confirm in Sky.")'

async function nativeFolder() {
  if (process.platform !== 'darwin') throw new AgentError('Open Sky on the owner’s Mac to link a folder.')
  const result = await runExecutable('/usr/bin/osascript', ['-e', choose], { timeout: 120000, maxBuffer: 8192 })
  if (result.success && result.stdout) return result.stdout.replace(/\r?\n$/, '')
  if (/\(-128\)\s*$/.test(result.stderr)) return null
  throw new AgentError('Sky could not open the folder picker. Unlock the owner’s Mac and try again.')
}

type Pick = Root & { expires: number; preview: Selection['preview']; members: string[] }
const picks = (owner: string) => join(owner, 'folder-picks')
const pickPath = (owner: string, id: string) => join(picks(owner), id + '.json')
const expired = 'This folder preview expired. Remove it and choose the folder again.'

async function checkScope(location: string, owner: string, roots: Roots) {
  const home = await realpath(homedir())
  const includes = (parent: string, child: string) =>
    child === parent || child.startsWith(parent.endsWith('/') ? parent : parent + '/')
  if (includes(location, home) || location.split('/').some((p) => p.startsWith('.')))
    throw new AgentError('Choose a specific, visible work folder inside your home or on an external drive.')
  for (const path of [owner, ...Object.values(roots).map((root) => dirname(root))]) {
    const reserved = await realpath(path).catch(() => resolve(path))
    if (includes(location, reserved) || includes(reserved, location))
      throw new AgentError('Choose a folder outside Sky’s private settings and agent directories.')
  }
}

// A browser cannot offer a path. Only the native chooser creates a short-lived,
// opaque preview. An unfinished setup can save its ID without granting any access.
export async function pickFolder(owner: string, roots: Roots, picker = nativeFolder): Promise<Selection | null> {
  const path = await picker()
  if (!path) return null
  try {
    const root = await rootOf(path)
    await checkScope(root.location, owner, roots)
    const rows = await inventory(root, true)
    const preview = summarize(rows)
    const id = randomUUID()
    for (const name of await readdir(picks(owner)).catch(() => [])) {
      if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue
      const file = join(picks(owner), name)
      const earlier = await readJson<Pick>(file)
      if (earlier && earlier.expires <= now()) await unlink(file).catch(() => {})
    }
    await writeJson(pickPath(owner, id), {
      ...root,
      preview,
      expires: now() + 86400000,
      members: rows.map((row) => row.identity),
    })
    return { id, name: basename(root.location).slice(0, 100), access: { ...readOnly }, preview }
  } catch (error) {
    if (error instanceof AgentError) throw error
    throw new AgentError('Sky couldn’t preview this folder. Check its Mac permissions or choose a different folder.')
  }
}

function unique(grants: Grant[]) {
  if (grants.length > 16) throw new AgentError('Unlink a folder before adding another. Each agent can link 16 folders.')
  if (new Set(grants.map((g) => g.name.toLowerCase())).size !== grants.length)
    throw new AgentError('Another linked folder has this name. Choose a different name.')
  for (const grant of grants) {
    if (
      grants.some(
        (other) =>
          grant !== other && (grant.identity === other.identity || grant.location.startsWith(other.location + '/')),
      )
    )
      throw new AgentError('This folder overlaps another link. Edit the existing link in Resources instead.')
  }
}

export async function prepareLinks(owner: string, roots: Roots, input: Selection[]) {
  const grants: Grant[] = []
  for (const { id, name, access } of selections.parse(input)) {
    const pick = await readJson<Pick>(pickPath(owner, id))
    if (!pick || pick.expires <= now()) throw new AgentError(name + ' · ' + expired)
    await checkScope(pick.location, owner, roots)
    await verifyRoot(pick)
    grants.push({
      id,
      name,
      access,
      preview: pick.preview,
      location: pick.location,
      identity: pick.identity,
      version: randomUUID(),
      suspended: false,
      members: access.future ? undefined : pick.members,
    })
  }
  unique(grants)
  return grants
}

function report(grants: Grant[]): LinkedFolder[] {
  return grants.map(({ id, name, access, preview, location, suspended, version }) => ({
    id,
    name,
    access,
    preview,
    location,
    suspended,
    version,
  }))
}

export function invalidate(state: Policy, id: string) {
  state.pending = state.pending.filter(({ request }) => !('folder' in request && request.folder === id))
}

async function record(local: string, grant: Grant, action: string) {
  await logEvent(local, 'policy', 'complete', action + ' · ' + grant.name, undefined, {
    operation: 'folder.' + action,
    actor: 'owner',
    grant: grant.version,
    evidence: 'confirmed',
    target: grant.name,
  })
}

export async function linkFolders(owner: string, local: string, state: Policy, grants: Grant[]) {
  state.folders = [...(state.folders ?? []), ...grants]
  unique(state.folders)
  await savePolicy(local, state)
  for (const grant of grants) {
    await unlink(pickPath(owner, grant.id)).catch(() => {})
    await record(local, grant, 'link')
  }
}

// Restoring the registration from Trash must never silently restore access to the Mac.
export async function removeWithLinksRevoked(local: string, registration: string, move: () => Promise<void>) {
  const state = await policy(local, registration)
  if (!state.folders?.length && !state.calendars?.length) return move()
  const original = await lstat(join(local, 'agent.json'))
  await savePolicy(local, {
    ...state,
    folders: [],
    calendars: [],
    pending: state.pending.filter(({ request }) => !('folder' in request)),
  })
  try {
    await move()
  } catch (error) {
    // A failed move can roll back all three directories. Restore only the same registration.
    const current = await lstat(join(local, 'agent.json')).catch(() => null)
    if (current && current.ino === original.ino && current.dev === original.dev) await savePolicy(local, state)
    throw error
  }
}

// The owner never has to guess which of two linked folders supplied a report's photo.
export async function reportPhoto(local: string, registration: string, folder: string, path: string) {
  const state = await policy(local, registration)
  if (state.settings.paused) return
  const links = (state.folders ?? []).filter((link) => !folder || link.name === folder)
  if (links.length !== 1 || links[0].suspended || !links[0].access.read) return
  const [grant] = links
  try {
    return await currentPhoto(grant, path)
  } catch (error) {
    if (!missing(error) || !grant.access.subfolders) throw error
  }
  // An agent can file a photo after writing its report. Only follow an exact, confirmed move
  // under this grant to an existing member. Never open a path taken from the activity text.
  const files = await inventory(grant, true, grant.members)
  const destinations = new Map<string, string>()
  for (const file of files) {
    if (file.kind !== 'file' || basename(file.path) !== basename(path)) continue
    const move = describeChange({
      op: 'folder.move',
      folder: grant.id,
      version: file.version,
      path,
      destination: file.path,
    })
    destinations.set(grant.name + ' · ' + move, file.path)
  }
  if (!destinations.size) return
  let checked = 0
  for await (const entry of history(local)) {
    if (++checked > 5000) break
    if (
      entry.grant !== grant.version ||
      entry.operation !== 'folder.move' ||
      entry.status !== 'complete' ||
      entry.evidence !== 'confirmed'
    )
      continue
    const destination = destinations.get(entry.detail)
    if (destination) return currentPhoto(grant, destination)
  }
}

// The caller holds the registration lock, including for revocation while the VM is stopped.
export async function manageFolders(owner: string, roots: Roots, registration: string, command?: FolderCommand) {
  if (command && command.registration !== registration) throw new AgentError(changed)
  const local = roots.DIR_SKY_LOCAL
  const state = await policy(local, registration)
  const links = state.folders ?? []
  if (!command) return report(links)
  if (command.action === 'link') {
    await linkFolders(owner, local, state, await prepareLinks(owner, roots, [command.selection]))
  } else {
    const grant = links.find((link) => link.id === command.id)
    if (!grant || grant.version !== command.version) throw new AgentError(changed)
    if (command.action === 'revoke') state.folders = links.filter((link) => link !== grant)
    else {
      if (command.action === 'suspend') {
        if (!command.suspended) await verifyRoot(grant)
        grant.suspended = command.suspended
      } else {
        if (grant.access.future && !command.access.future) {
          const rows = await inventory(grant, true)
          grant.preview = summarize(rows)
          grant.members = rows.map((row) => row.identity)
        }
        if (command.access.future) grant.members = undefined
        grant.name = command.name
        grant.access = command.access
        unique(links)
      }
      grant.version = randomUUID()
    }
    invalidate(state, grant.id)
    await savePolicy(local, state)
    await record(local, grant, command.action === 'suspend' && !command.suspended ? 'resume' : command.action)
  }
  return report(state.folders ?? [])
}
