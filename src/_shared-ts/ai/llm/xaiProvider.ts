import { createXai, type XaiProvider } from '@ai-sdk/xai'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { keychainAuthFetch, readKey } from '#shared/ai/keychainAuthFetch.ts'
import { createModelFetch } from './modelFetch.ts'

/**
 * xAI (Grok) provider for the Vercel AI SDK.
 *
 * Reads its key from the OS keychain entry `xai/main` (Settings › Connections › xAI,
 * or `sky secrets:set xai main`), falling back to `XAI_API_KEY` (or legacy `X_AI_KEY`)
 * from `src/.env` when the keychain holds none.
 */
export const XAI_BASE_URL = 'https://api.x.ai/v1'
export const XAI_RESPONSES = `${XAI_BASE_URL}/responses`
export const XAI_SECRET = {
  category: 'xai',
  name: 'main',
  env: 'XAI_API_KEY',
  fallbackEnv: ['X_AI_KEY'],
} as const

export const MISSING_XAI_KEY =
  'No xAI API key. Add one under Settings › Connections › xAI, or run ' +
  `\`sky secrets:set ${XAI_SECRET.category} ${XAI_SECRET.name}\`, or set XAI_API_KEY.`

export function createXaiProvider(options: { secrets: SecretsProvider; fetch?: typeof fetch }): XaiProvider {
  return createXai({
    baseURL: XAI_BASE_URL,
    // The SDK insists on a key at construction; the real one rides in on the fetch.
    apiKey: 'keychain',
    fetch: keychainAuthFetch(options.secrets, XAI_SECRET, MISSING_XAI_KEY, createModelFetch({ fetch: options.fetch })),
  })
}

const keychain = new KeychainSecretsProvider()

let _xai: XaiProvider | null = null

/** The process-wide xAI provider, keyed from the OS keychain or src/.env. */
export function xai(): XaiProvider {
  _xai ??= createXaiProvider({ secrets: keychain })
  return _xai
}

/** The key itself, for a request outside the SDK. */
export function xaiKey(secrets: SecretsProvider = keychain): Promise<string> {
  return readKey(secrets, XAI_SECRET, MISSING_XAI_KEY)
}
