import { dlopen, ptr } from 'bun:ffi'
import { AgentError } from '../host.ts'

// Keep directory handles pinned for the actual mutation. Node's rename replaces an
// existing destination. Darwin's RENAME_EXCL checks for conflicts in the rename itself.
const system = dlopen('/usr/lib/libSystem.B.dylib', {
  renameatx_np: { args: ['i32', 'ptr', 'i32', 'ptr', 'u32'], returns: 'i32' },
  mkdirat: { args: ['i32', 'ptr', 'u16'], returns: 'i32' },
}).symbols
const RENAME_EXCL = 4
const name = (value: string) => Buffer.from(value + '\0')

export function moveExclusive(from: number, source: string, to: number, destination: string) {
  const before = name(source)
  const after = name(destination)
  if (system.renameatx_np(from, ptr(before), to, ptr(after), RENAME_EXCL) !== 0)
    throw new AgentError(
      'Could not move “' +
        source +
        '”. Check the destination name, volume and Mac permissions. No files were replaced.',
    )
}

export function createDirectory(parent: number, leaf: string) {
  const target = name(leaf)
  if (system.mkdirat(parent, ptr(target), 0o700) !== 0)
    throw new AgentError('Could not create “' + leaf + '”. Choose an unused name and check Mac permissions.')
}
