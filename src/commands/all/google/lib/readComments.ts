import { READ_LIMIT_CHARS } from '#commands/lib/chat/readPage.ts'
import { GoogleApiError, type GoogleClient } from '#lib/google/client.ts'
import { compactComments, listCommentsPage } from '#lib/google/comments.ts'
import type { CommentReply, CompactComment } from '#lib/google/comments.ts'
import { hash } from '#lib/outbox/files.ts'

interface CommentPosition {
  pageToken?: string
  offset?: number
  version?: string
}

export interface CommentReadOptions extends CommentPosition {
  includeResolved?: boolean
  countsOnly?: boolean
}

/** A continuation within a thread refers back to the opening comment already delivered. */
interface ContinuedComment {
  id: string
  replyCount: number
  replyOffset: number
  replies: CommentReply[]
}

export interface CommentPage {
  comments: Array<CompactComment | ContinuedComment>
  countsOnly: boolean
  repliesReturned: number
  complete: boolean
  next?: CommentPosition
}

export class CommentPageError extends Error {}

export async function readComments(
  client: GoogleClient,
  fileId: string,
  options: CommentReadOptions = {},
): Promise<CommentPage> {
  const { countsOnly = false, includeResolved = !countsOnly, pageToken, offset = 0 } = options
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new CommentPageError(`Invalid comment offset for ${fileId}. Use the position returned in next.`)
  }
  const drive = await listCommentsPage(client, fileId, { pageToken, countsOnly }).catch((err: unknown) => {
    if (pageToken && err instanceof GoogleApiError && err.status === 400) {
      throw new CommentPageError(
        `Drive could not continue the comment read for ${fileId}. Restart from the first page. ${err.message}`,
      )
    }
    throw err
  })
  const threads = compactComments(
    (drive.comments ?? []).filter((c) => includeResolved || !c.resolved),
    countsOnly,
  )
  // A new reply can shift the offset without changing the exported document body.
  const version = hash(JSON.stringify([client.email, fileId, countsOnly, includeResolved, pageToken, threads]))
  if (offset > 0 && options.version !== version) {
    throw new CommentPageError(`The comment page for ${fileId} needs a matching version. Restart the comment read.`)
  }

  const comments: CommentPage['comments'] = []
  let repliesReturned = 0
  let chars = 0
  let position = 0
  for (const { replies = [], ...opening } of threads) {
    const start = position
    position += 1 + replies.length
    if (position <= offset) continue
    // Each thread contributes its opening at index zero, followed by its replies.
    const firstMessage = Math.max(0, offset - start)
    const pageReplies: CommentReply[] = []
    const thread: CompactComment | ContinuedComment =
      firstMessage === 0
        ? { ...opening, ...(!countsOnly && { replies: pageReplies }) }
        : { id: opening.id, replyCount: opening.replyCount, replyOffset: firstMessage - 1, replies: pageReplies }

    // Page at message boundaries. A single oversized message gets a page to itself so its text stays intact.
    for (let message = firstMessage; message <= replies.length; message++) {
      const reply = message > 0 ? replies[message - 1] : undefined
      const size = JSON.stringify(reply ?? opening).length
      if (chars > 0 && chars + size > READ_LIMIT_CHARS) {
        return {
          comments,
          countsOnly,
          repliesReturned,
          complete: false,
          next: { ...(pageToken && { pageToken }), offset: start + message, version },
        }
      }
      if (message === firstMessage) comments.push(thread)
      chars += size
      if (reply) {
        pageReplies.push(reply)
        repliesReturned++
      }
    }
  }
  if (offset > 0 && comments.length === 0) {
    throw new CommentPageError(
      `Comment offset ${offset} is past the end of this page for ${fileId}. Restart the comment read.`,
    )
  }
  return {
    comments,
    countsOnly,
    repliesReturned,
    complete: !drive.nextPageToken,
    ...(drive.nextPageToken && { next: { pageToken: drive.nextPageToken } }),
  }
}
