import { afterAll, beforeAll, spyOn } from 'bun:test'
import * as loader from '#shared/config/loader.ts'

/**
 * For a test file that pins what Sky ships: its presets, its roles, their defaults. While the
 * file's tests run, code that reads the person's own ~/.sky/config.jsonc sees none, so a preset or
 * a role chosen in Settings cannot change the result on that one machine. A read of another path,
 * such as a test's own config file, is untouched.
 */
export function withShippedConfig(): void {
  let spy: { mockRestore(): void } | undefined
  beforeAll(() => {
    const read = loader.readSkyConfigFile
    spy = spyOn(loader, 'readSkyConfigFile').mockImplementation((...args) => (args.length === 0 ? null : read(...args)))
  })
  afterAll(() => spy?.mockRestore())
}
