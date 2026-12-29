import { mkdir, readdir, readFile, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { DIR_SKY_LOCAL } from '#config'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'

// Transcripts hold command output. Keep them on the VM's own disk, never in the folders shared with the host.
const saved = join(DIR_SKY_LOCAL, 'terminal')
const abandoned = 30 * 24 * 60 * 60_000

/** The folder where the harness saves one unfinished job. Opening the same job again finds what the last run left.
 * A canceled or revised assignment never comes back for its job, so clear old ones here. */
export async function openJob(job: string, root = saved): Promise<string> {
  const folder = join(root, job)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const now = epochMillisecondsNow()
  await utimes(folder, now / 1000, now / 1000)
  for (const name of await readdir(root)) {
    const info = await stat(join(root, name)).catch(() => undefined)
    if (info && now - info.mtimeMs > abandoned) await closeJob(name, root)
  }
  return folder
}

/** Only once the job's result is recorded elsewhere, or a crash in between would lose the work. */
export async function closeJob(job: string, root = saved): Promise<void> {
  await rm(join(root, job), { recursive: true, force: true })
}

// A saved Codex thread without a Pi takeover can be resumed with today's harness.
export async function interruptedCodexThread(job: string, root = saved) {
  if (!/^[a-f0-9]{64}-\d+$/.test(job)) return false
  const dir = join(root, job)
  try {
    if ((await readdir(dir)).includes('fallback.json')) return false
    return z.uuid().safeParse(JSON.parse(await readFile(join(dir, 'codex', 'thread.json'), 'utf8'))).success
  } catch {
    return false
  }
}

// Older installations kept only a generic failure on the project. Recover this one known
// refusal from the unfinished Pi job. Never copy a transcript or a URL into shared state.
export async function legacyPublicRead(job: string, root = saved) {
  if (!/^[a-f0-9]{64}-\d+$/.test(job)) return false
  try {
    const dir = join(root, job)
    const name = (await readdir(dir))
      .filter((entry) => entry.endsWith('.jsonl'))
      .sort()
      .at(-1)
    if (!name) return false
    const file = join(dir, name)
    if ((await stat(file)).size > 32 * 1024 * 1024) return false
    const calls = new Set<string>()
    let read = false
    let refused = false
    for (const line of (await readFile(file, 'utf8')).split('\n')) {
      if (!line.trim()) continue
      const entry = JSON.parse(line)
      if (entry.type !== 'message') continue
      const message = entry.message
      refused = false
      if (message.role === 'toolResult') {
        if (message.isError === false && calls.has(message.toolCallId)) read = true
        continue
      }
      if (message.role === 'assistant' && message.stopReason === 'error') {
        refused =
          read &&
          message.provider === 'anthropic' &&
          message.errorMessage ===
            '403 {"error":{"message":"This operation is outside the agent’s shared model access."}}'
        continue
      }
      read = false
      calls.clear()
      if (message.role !== 'assistant' || message.stopReason !== 'toolUse') continue
      for (const block of message.content) {
        if (
          block.type === 'toolCall' &&
          block.name === 'read_public_page' &&
          typeof block.id === 'string' &&
          typeof block.arguments?.url === 'string' &&
          block.arguments.url.startsWith('https://')
        )
          calls.add(block.id)
      }
    }
    return refused
  } catch {
    return false
  }
}
