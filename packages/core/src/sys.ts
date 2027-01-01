export * from '../../../src/_shared-ts/sys/mod.ts'
export {
  hasExecutable,
  resolveExecutablePath,
  runExecutable,
  runExecutableJSON,
} from '../../../src/lib/sys/executable.ts'

// Extensions can update independently of the Sky checkout that supplies this package.
export {
  /** @deprecated Use hasExecutable. */
  hasExecutable as isCommandAvailable,
  /** @deprecated Use runExecutable. */
  runExecutable as runCommand,
  /** @deprecated Use runExecutableJSON. */
  runExecutableJSON as runCommandJSON,
} from '../../../src/lib/sys/executable.ts'
