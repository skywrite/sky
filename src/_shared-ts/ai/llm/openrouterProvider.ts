import { createOpenAI } from '@ai-sdk/openai'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { keychainAuthFetch } from '../keychainAuthFetch.ts'
import { createModelFetch } from './modelFetch.ts'

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
export const OPENROUTER_CHAT = OPENROUTER_BASE_URL + '/chat/completions'
export const OPENROUTER_SECRET = { category: 'openrouter', name: 'main', env: 'OPENROUTER_API_KEY' } as const
export const MISSING_OPENROUTER_KEY = 'Connect OpenRouter under Settings → Connections or set OPENROUTER_API_KEY.'

export function createOpenRouter(secrets: SecretsProvider, network?: typeof fetch) {
  return createOpenAI({
    name: 'openrouter',
    baseURL: OPENROUTER_BASE_URL,
    apiKey: 'keychain',
    fetch: keychainAuthFetch(secrets, OPENROUTER_SECRET, MISSING_OPENROUTER_KEY, createModelFetch({ fetch: network })),
  })
}

export const openrouter = createOpenRouter(new KeychainSecretsProvider())
