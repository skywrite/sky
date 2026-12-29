import { z } from 'zod'
import {
  reviewSlackMessage,
  sendSlackMessage,
  SlackDestination,
  type SlackReview,
} from '#commands/all/slack/lib/send.ts'
import { BeeperDestination } from '#lib/beeper/destinations.ts'
import { reviewBeeperMessage, sendBeeperMessage, type BeeperReview } from '#lib/beeper/send.ts'
import { attachmentDescription } from '#lib/google/attachments.ts'
import type { MimeAttachment } from '#lib/google/mime.ts'
import { EmailDestination, reviewEmail, sendEmail, type EmailReview } from '#lib/google/send.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import type { SendPermissions } from './permissions.ts'

export type MessageHost = { permissions: SendPermissions; secrets: SecretsProvider }
export type MessageFiles = { beeper?: File; gmail?: readonly MimeAttachment[] }
const GmailDestination = EmailDestination.extend({ kind: z.literal('gmail') }).strict()
const chats = [BeeperDestination, SlackDestination.strict()] as const
export const Destination = z.union([...chats, GmailDestination])
// A browser request may only upload files or select this chat's downloads. Explicit paths are for tool approvals.
export const ToolDestination = z.union([
  ...chats,
  GmailDestination.extend({ attachments: z.array(z.string().min(1)).optional().describe(attachmentDescription) }),
])
export type Destination = z.infer<typeof Destination>
export type Review = SlackReview | EmailReview | BeeperReview
export type ReviewedSend = {
  review: Review
  send: (signal?: AbortSignal) => Promise<{ url: string } | { beeperMessageID: string }>
}

export async function reviewMessage(
  host: MessageHost,
  destination: Destination,
  text: string,
  signal?: AbortSignal,
  files: MessageFiles = {},
): Promise<ReviewedSend> {
  if (destination.kind === 'beeper') {
    const file = files.beeper
    const review = await reviewBeeperMessage(host, destination, text, false, file)
    return { review, send: (signal) => sendBeeperMessage(host, review, file, signal) }
  }
  if (destination.kind === 'gmail') {
    const attachments = files.gmail
    const review = await reviewEmail(host, destination, text, 'send', attachments)
    return { review, send: (signal) => sendEmail(host, review, signal, attachments) }
  }
  const review = await reviewSlackMessage(host.permissions, destination, text, signal)
  return { review, send: (signal) => sendSlackMessage(host.permissions, review, signal) }
}
