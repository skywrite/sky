import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import { diagnostic } from '../diagnostic.ts'
import { installRequest, type Receipt } from './policy.ts'

export const installDescription =
  'Install portable tools such as ffmpeg and jq from Nixpkgs with Flox. Use exact names. ' +
  'For Ubuntu libraries or system components only, request source "ubuntu" separately with exact Ubuntu names. ' +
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
      diagnostic: diagnostic('parent.software', 'install', 'invalid_request', 'packages'),
      message: 'Use 1 to 32 exact package names without flags, paths or versions.',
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
          diagnostic: diagnostic('parent.software', 'install', response.status === 409 ? 'busy' : 'unconfirmed'),
          message: 'The package worker is busy. Check Settings → Software & Updates and retry.',
          packages: [],
        }
      const receipt = (await response.json()) as Receipt
      if (!receipt.success)
        receipt.diagnostic ??= diagnostic(
          'parent.software',
          'install',
          receipt.status === 'review' ? 'review' : receipt.status === 'denied' ? 'disabled' : 'unconfirmed',
        )
      return receipt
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
        diagnostic: diagnostic('parent.software', 'install', 'unconfirmed'),
        message:
          'The package connection closed. Check Settings → Software & Updates on the owner’s Sky before retrying.',
        packages: [],
      }
    }
  }
}
