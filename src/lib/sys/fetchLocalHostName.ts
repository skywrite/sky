import { runExecutable } from './executable.ts'

export default async function fetchLocalHostName(): Promise<string> {
  const { stdout } = await runExecutable('scutil', ['--get', 'LocalHostName'])
  return stdout
}
