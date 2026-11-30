import truncate from '#shared/strings/truncate.ts'
import type { GoogleClient } from './client.ts'
import { DRIVE_FILES_URL } from './drive.ts'

// The Drive comments API rejects calls without an explicit fields selector.
const COMMENT_FIELDS = 'id,anchor,content,author(displayName,me),createdTime,resolved,quotedFileContent(value)'
const READ_REPLY_FIELDS = 'id,content,author(displayName,me),createdTime,action,deleted'

export interface DriveCommentAuthor {
  displayName?: string
  me?: boolean
}

export interface DriveReply {
  id: string
  content?: string
  author?: DriveCommentAuthor
  createdTime?: string
  action?: 'resolve' | 'reopen'
  deleted?: boolean
}

export interface DriveComment {
  id: string
  anchor?: string
  content?: string
  author?: DriveCommentAuthor
  createdTime?: string
  resolved?: boolean
  quotedFileContent?: { value?: string }
  replies?: DriveReply[]
}

/**
 * Leave a file-level comment. Anchored comments are not creatable by
 * third-party apps on Google-editor files (the anchor format is opaque and
 * undocumented, and silently degrades), so location context belongs in the
 * content itself ("Slide 3: ...") and optionally in quotedFileContent — the
 * comments panel displays the quote alongside the comment, making it
 * self-locating.
 */
export async function createComment(
  client: GoogleClient,
  fileId: string,
  content: string,
  options: { quoted?: string } = {},
): Promise<DriveComment> {
  const url = new URL(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}/comments`)
  url.searchParams.set('fields', COMMENT_FIELDS)
  const body: Record<string, unknown> = { content }
  if (options.quoted?.trim()) body.quotedFileContent = { value: options.quoted.trim() }
  return await client.postJson<DriveComment>(url.toString(), body)
}

export async function listCommentsPage(
  client: GoogleClient,
  fileId: string,
  options: { pageToken?: string; countsOnly?: boolean; pageSize?: number } = {},
): Promise<{ comments?: DriveComment[]; nextPageToken?: string }> {
  const url = new URL(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}/comments`)
  const replies = options.countsOnly ? 'id' : READ_REPLY_FIELDS
  url.searchParams.set('fields', `comments(${COMMENT_FIELDS},replies(${replies})),nextPageToken`)
  url.searchParams.set('pageSize', String(options.pageSize ?? 25))
  if (options.pageToken) url.searchParams.set('pageToken', options.pageToken)
  return await client.getJson(url.toString())
}

const MAX_COMMENTS = 300

/** Recent threads for verifying a newly created anchor. Review tools continue through every Drive page. */
export async function listComments(
  client: GoogleClient,
  fileId: string,
  options: { includeResolved?: boolean } = {},
): Promise<DriveComment[]> {
  const comments: DriveComment[] = []
  let pageToken: string | undefined
  do {
    const body = await listCommentsPage(client, fileId, { pageToken, pageSize: 100 })
    comments.push(...(body.comments ?? []))
    pageToken = body.nextPageToken
  } while (pageToken && comments.length < MAX_COMMENTS)
  return options.includeResolved ? comments : comments.filter((c) => !c.resolved)
}

/** Reply on a comment thread; with resolve, the reply also closes the thread. */
export async function createReply(
  client: GoogleClient,
  fileId: string,
  commentId: string,
  options: { content: string; resolve?: boolean },
): Promise<DriveReply> {
  const url = new URL(
    `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}/comments/${encodeURIComponent(commentId)}/replies`,
  )
  url.searchParams.set('fields', 'id,content,action')
  const body: Record<string, unknown> = { content: options.content }
  if (options.resolve) body.action = 'resolve'
  return await client.postJson<DriveReply>(url.toString(), body)
}

/** Delete a whole comment thread (including its replies). */
export async function deleteComment(client: GoogleClient, fileId: string, commentId: string): Promise<void> {
  await client.request(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}/comments/${encodeURIComponent(commentId)}`, {
    method: 'DELETE',
  })
}

export interface CompactComment {
  id: string
  author: string
  created?: string
  content: string
  quoted?: string
  /** True when the comment carries a native editor anchor (highlights a passage, cell, or slide). */
  anchored?: boolean
  resolved?: boolean
  replyCount: number
  replies?: CommentReply[]
}

export interface CommentReply {
  id: string
  author: string
  created?: string
  content?: string
  action?: DriveReply['action']
  deleted?: boolean
}

const CONTENT_LIMIT = 4000
const QUOTED_LIMIT = 500

function authorName(author?: DriveCommentAuthor): string {
  const name = author?.displayName ?? 'Unknown'
  return author?.me ? `${name} (me)` : name
}

/** Drive supplies replies in chronological order, including actions that have no written message. */
export function compactComments(comments: DriveComment[], countsOnly = false): CompactComment[] {
  return comments.map((comment) => {
    const content = comment.content ?? ''
    const compact: CompactComment = {
      id: comment.id,
      author: authorName(comment.author),
      content: countsOnly ? truncate(content.trim(), CONTENT_LIMIT, '…') : content,
      replyCount: comment.replies?.length ?? 0,
    }
    if (comment.createdTime) compact.created = comment.createdTime
    if (!countsOnly) {
      compact.replies = (comment.replies ?? []).map(({ id, author, createdTime, content, action, deleted }) => ({
        id,
        author: authorName(author),
        ...(createdTime && { created: createdTime }),
        ...(content !== undefined && { content }),
        ...(action && { action }),
        ...(deleted && { deleted }),
      }))
    }
    const quote = comment.quotedFileContent?.value ?? ''
    const quoted = countsOnly ? truncate(quote.trim(), QUOTED_LIMIT, '…') : quote
    if (quoted) compact.quoted = quoted
    if (comment.anchor) compact.anchored = true
    if (!countsOnly || comment.resolved) compact.resolved = comment.resolved === true
    return compact
  })
}
