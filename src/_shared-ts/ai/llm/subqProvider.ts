import { createOpenAI, type OpenAIProvider } from '@ai-sdk/openai'
import { TypeSafeClient } from '@typesafe-ai/sdk'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { keychainAuthFetch, readKey } from '#shared/ai/keychainAuthFetch.ts'
import { createModelFetch } from './modelFetch.ts'

/**
 * SubQ (Subquadratic) provider for both language models (SubQ Savant) and
 * decision models (SubQ Snap).
 *
 * One API key works for both products. It lives in the OS keychain entry
 * `subq/main` (Settings › Connections › SubQ, or `sky secrets:set subq main`),
 * falling back to `SUBQ_API_KEY` from `src/.env` when the keychain holds none.
 *
 * Language models use Chat Completions (`/v1/chat/completions`) via `.chat(id)`
 * rather than Responses: Chat Completions supports prompt caching
 * (`prompt_tokens_details.cached_tokens`), inline images (`image_url` data
 * URIs), and inline PDFs (`file_data`), and does not permanently retain
 * conversations server-side.
 *
 * Decision models speak the same System One contract as TypeSafe's Jev at
 * `POST https://api.subq.ai/v1/systemone`, so `createSubQDecisionClient`
 * reuses `TypeSafeClient` pointed at `SUBQ_ORIGIN`.
 */
export const SUBQ_ORIGIN = 'https://api.subq.ai'
export const SUBQ_BASE_URL = `${SUBQ_ORIGIN}/v1`
export const SUBQ_SECRET = { category: 'subq', name: 'main', env: 'SUBQ_API_KEY' } as const

/** Pinned SubQ Savant release (4M-token context window, always-on reasoning). */
export const SUBQ_SAVANT_MODEL = 'subq-savant-1.5'

/**
 * Pinned SubQ Snap decision release (384K-token context window).
 *
 * Pinned to an explicit release rather than `subq-snap-latest` so decision
 * gates do not drift silently and requests stay on the model's separate rate-
 * limit pool. Checked 2026-12-03: `subq-snap-1.2` is live on `api.subq.ai`
 * (`subq-snap-1.3` is documented for 2026-12-04 and currently answers 403).
 */
export const SUBQ_SNAP_MODEL = 'subq-snap-1.2'

export const MISSING_SUBQ_KEY =
  'No SubQ API key. Add one under Settings › Connections › SubQ, or run ' +
  `\`sky secrets:set ${SUBQ_SECRET.category} ${SUBQ_SECRET.name}\`.`

/** Per attempt for decision requests, matching TypeSafe Jev. */
const DECISION_TIMEOUT_MS = 10_000

export function createSubQProvider(options: { secrets: SecretsProvider; fetch?: typeof fetch }): OpenAIProvider {
  return createOpenAI({
    name: 'subq',
    baseURL: SUBQ_BASE_URL,
    // The SDK insists on a key at construction; the real one rides in on the fetch.
    apiKey: 'keychain',
    fetch: keychainAuthFetch(
      options.secrets,
      SUBQ_SECRET,
      MISSING_SUBQ_KEY,
      createModelFetch({ fetch: options.fetch }),
    ),
  })
}

const keychain = new KeychainSecretsProvider()

let _subq: OpenAIProvider | null = null

/** The process-wide SubQ language-model provider, keyed from the OS keychain or src/.env. */
export function subq(): OpenAIProvider {
  _subq ??= createSubQProvider({ secrets: keychain })
  return _subq
}

/** The key itself, for a request outside the SDK. */
export function subqKey(secrets: SecretsProvider = keychain): Promise<string> {
  return readKey(secrets, SUBQ_SECRET, MISSING_SUBQ_KEY)
}

/** A decision client keyed from `subq/main` (or `SUBQ_API_KEY`), asking `model` (default `SUBQ_SNAP_MODEL`). */
export function createSubQDecisionClient(options: {
  secrets: SecretsProvider
  model?: string
  baseURL?: string
  fetch?: typeof fetch
}): TypeSafeClient {
  return new TypeSafeClient({
    // The SDK insists on a key at construction; the real one rides in on the fetch.
    apiKey: 'keychain',
    baseURL: options.baseURL ?? SUBQ_ORIGIN,
    defaultModel: options.model ?? SUBQ_SNAP_MODEL,
    // The shared inference relay validates the uncompressed JSON body.
    compression: false,
    fetch: keychainAuthFetch(options.secrets, SUBQ_SECRET, MISSING_SUBQ_KEY, options.fetch),
    logLevel: 'off',
    timeout: DECISION_TIMEOUT_MS,
  })
}
