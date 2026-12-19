import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import { installRequest, type Receipt } from './policy.ts'

export const installDescription =
  'Install missing Ubuntu dependencies in your own VM for authorized work. Use exact package names such as ffmpeg and jq. ' +
  'Verify the tools and resume the task after success. Respect read-only instructions, denials and pending reviews. ' +
  'Never use sudo, change repositories, or bypass the package policy.'

export async function requestPackages(
  body: unknown,
  signal?: AbortSignal,
  unix = join(DIR_SKY_LOCAL, 'software.sock'),
): Promise<Receipt> {
  const parsed = installRequest.safeParse(body)
  if (!parsed.success)
    return {
      success: false,
      status: 'denied',
      message: 'Use 1 to 32 exact Ubuntu package names without flags, paths or versions.',
      packages: [],
    }
  const options: RequestInit & { unix: string; timeout: false } = {
    unix,
    timeout: false,
    redirect: 'error',
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(parsed.data),
  }
  for (let i = 0; ; i++) {
    signal?.throwIfAborted()
    try {
      const response = await fetch('http://localhost/install', options)
      if (!response.ok)
        return {
          success: false,
          status: 'failed',
          message: 'The package worker is busy. Check Profile → Software and retry.',
          packages: [],
        }
      return (await response.json()) as Receipt
    } catch (error) {
      signal?.throwIfAborted()
      // Retry only before a connection. An interrupted installation may still be running.
      if (
        i < 10 &&
        ['ENOENT', 'ECONNREFUSED', 'ConnectionRefused'].includes((error as NodeJS.ErrnoException).code ?? '')
      ) {
        await delay(300)
        continue
      }
      return {
        success: false,
        status: 'failed',
        message: 'The package connection closed. Check Profile → Software on the owner’s Sky before retrying.',
        packages: [],
      }
    }
  }
}
