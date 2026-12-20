import { execFile } from 'node:child_process'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { isolatedWorkerEnv } from '#lib/jobs/mod.ts'
import { AgentError, createAgentsHost } from '../host.ts'
import type { Binding } from '../software/connection.ts'
import { broker } from './dispatch.ts'

// Approvals arrive on an owner-only pipe. This worker loads the immutable
// pending action from the registration and never serves the guest socket.
export function approve(binding: Binding, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ['--no-env-file', fileURLToPath(import.meta.url)],
      {
        env: isolatedWorkerEnv(),
        timeout: 120000,
        maxBuffer: 8192,
      },
      (error, output) => {
        try {
          if (error) throw error
          const receipt = z.object({ ok: z.boolean(), message: z.string() }).parse(JSON.parse(output))
          if (!receipt.ok) return reject(new AgentError(receipt.message))
          resolve()
        } catch {
          reject(
            new AgentError('The broker did not confirm delivery. Check Activity and the destination before retrying.'),
          )
        }
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify({ binding, id }) + '\n')
  })
}

if (import.meta.main) {
  const input = createInterface({ input: process.stdin })
  input.once('line', async (line) => {
    const { binding, id } = JSON.parse(line) as { binding: Binding; id: string }
    const host = createAgentsHost({ DIR_SKY_LOCAL: binding.owner, agentRoots: () => binding.roots })
    const { ok, message } = await broker(host, binding).review(id, true)
    process.stdout.write(JSON.stringify({ ok, message }))
  })
}
