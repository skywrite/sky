import { resolveGmailClient } from '#commands/all/google/email/lib/resolveGmailClient.ts'
import { getThread, hasGmailScope, listAccountEmails, listThreads, loadAccountTokens } from '#lib/google/mod.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import type { GmailInboxClient } from './gmailInbox.ts'

/** Reads every connected Gmail account with the owner's saved sign-in. It never asks to sign in. */
export function createGmailInboxClient(secrets: SecretsProvider): GmailInboxClient {
  return {
    listAccounts: async () => {
      const emails = await listAccountEmails(secrets)
      const runnable: string[] = []
      for (const email of emails) {
        const tokens = await loadAccountTokens(secrets, email)
        if (tokens && hasGmailScope(tokens)) runnable.push(email)
      }
      return runnable
    },
    listThreads: async (account, opts) => {
      const client = await resolveGmailClient({ secrets, requested: account, interactive: false })
      return listThreads(client, { q: opts.q, limit: opts.limit })
    },
    getThread: async (account, threadId, format) => {
      const client = await resolveGmailClient({ secrets, requested: account, interactive: false })
      return getThread(client, threadId, { format })
    },
  }
}
