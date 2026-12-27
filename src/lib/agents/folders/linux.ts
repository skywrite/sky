import { dlopen, ptr } from 'bun:ffi'

// The guest runs Ubuntu. A separate destination check followed by rename could replace a new file.
const system = dlopen('libc.so.6', {
  renameat2: { args: ['i32', 'ptr', 'i32', 'ptr', 'u32'], returns: 'i32' },
}).symbols
const RENAME_NOREPLACE = 1

export function moveExclusive(from: number, source: string, to: number, destination: string) {
  const before = Buffer.from(source + '\0')
  const after = Buffer.from(destination + '\0')
  if (system.renameat2(from, ptr(before), to, ptr(after), RENAME_NOREPLACE) !== 0)
    throw new Error('Could not move the file to an unused destination.')
}
