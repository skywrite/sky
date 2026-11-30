import { spyOn } from 'bun:test'
import { runToolCommand } from '#commands/lib/chat/notebookTools.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import { saveAccountTokens, saveOAuthClient } from '#lib/google/mod.ts'
import { assert, test } from '#test'
import type { CommentPage } from './lib/readComments.ts'
import GoogleRead from './read.ts'

test('google_read delivers a long discussion through the last Drive page on the original file', async () => {
  const target = 'https://drive.google.com/file/d/atlas-source/view'
  const opening = 'Which milestone moved?\n' + 'Opening details. '.repeat(300)
  const quoted = 'Quoted passage. '.repeat(40)
  const answer = 'First milestone. '.repeat(1300)
  const followUp = 'Revised schedule. '.repeat(1300)
  let question = opening
  const requests: string[] = []
  const context = CommandContext.test(config)
  await saveOAuthClient(context.secrets, { clientId: 'id', clientSecret: 'secret' })
  await saveAccountTokens(context.secrets, 'jane@example.com', { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const tasks = new CommandService(context)
  const get = spyOn(tasks, 'get').mockResolvedValue(GoogleRead)
  const http = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    if (url.pathname === '/drive/v3/files/atlas-source') {
      return Response.json({
        id: 'atlas-source',
        name: 'Atlas.docx',
        webViewLink: target,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
    }
    if (url.pathname !== '/drive/v3/files/atlas-source/comments') throw new Error('Unexpected Drive request')
    if (url.searchParams.get('pageToken') === 'next-drive-page') {
      return Response.json({ comments: [{ id: 'last', content: 'All milestones confirmed.' }] })
    }
    return Response.json({
      comments: [
        {
          id: 'thread',
          content: question,
          quotedFileContent: { value: quoted },
          replies: [
            { id: 'answer', content: answer },
            { id: 'closed', action: 'resolve' },
            { id: 'change', content: followUp, action: 'reopen' },
          ],
        },
      ],
      nextPageToken: 'next-drive-page',
    })
  }) as typeof fetch)
  const call = (position?: CommentPage['next']) =>
    runToolCommand(
      tasks,
      { commandName: 'google:read', toolName: 'google_read', needsApproval: false },
      { target, comments: true, ...position },
    )
  try {
    const pages: CommentPage[] = []
    let position: CommentPage['next']
    do {
      const result = await call(position)
      if (!result.success) throw new Error(String(result.error))
      const page = result as unknown as CommentPage
      pages.push(page)
      position = page.next
    } while (position && pages.length < 5)
    const first = pages[0]!.comments[0]!
    const continuation = pages[1]!.comments[0]!
    question = 'The discussion changed.'
    const stale = await call(pages[0]!.next)
    assert({
      given: 'an uploaded file with a conversation spanning the tool budget and a second Drive page',
      should: 'read the original discussion without conversion, deliver every reply once, and reject a shifted offset',
      actual: {
        opening: 'content' in first && first.content === opening && first.quoted === quoted,
        replies: pages
          .flatMap((page) => page.comments.flatMap((thread) => thread.replies ?? []))
          .map((reply) => [reply.id, reply.content, reply.action]),
        progress: pages.map((page) => [page.repliesReturned, page.complete]),
        continuing: 'replyOffset' in continuation && [
          continuation.id,
          continuation.replyCount,
          continuation.replyOffset,
        ],
        last: pages.at(-1)!.comments[0]?.id,
        stale: stale.success === false && String(stale.error).includes('Restart'),
        readOnly: requests.every(
          (request) =>
            request === 'GET /drive/v3/files/atlas-source' || request === 'GET /drive/v3/files/atlas-source/comments',
        ),
      },
      expected: {
        opening: true,
        replies: [
          ['answer', answer, undefined],
          ['closed', undefined, 'resolve'],
          ['change', followUp, 'reopen'],
        ],
        progress: [
          [2, false],
          [1, false],
          [0, true],
        ],
        continuing: ['thread', 3, 2],
        last: 'last',
        stale: true,
        readOnly: true,
      },
    })
  } finally {
    http.mockRestore()
    get.mockRestore()
  }
})
