import { spyOn } from 'bun:test'
import { Buffer } from 'node:buffer'
import { symlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import * as manifest from '#commands/all/cli/_commandsManifest.ts'
import { createNotebookTools, getApprovalFormatter } from '#commands/lib/chat/notebookTools.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import { commandDescriptionToSchema } from '#commands/lib/jsonSchema.ts'
import { BufferedOutput } from '#commands/lib/output/BufferedOutput.ts'
import { assert, test } from '#test'
import { commandArgs, withGmail } from '../../lib/testGmail.ts'
import DraftNew from '../new.ts'
import DraftReply from '../reply.ts'
import DraftUpdate from '../update.ts'
import { GmailDraftFiles } from './attachments.ts'

const headers = [
  { name: 'From', value: 'sam@example.com' },
  { name: 'To', value: 'jane@example.com' },
  { name: 'Subject', value: 'Atlas' },
  { name: 'Message-ID', value: '<atlas@example.com>' },
]

test('Gmail draft tools approve the named files and preserve reply threading', async () => {
  const writes: { threadId?: string; mime: string }[] = []
  await withGmail(
    (url, init) => {
      if (url.pathname.endsWith('/threads/atlas'))
        return { messages: [{ id: 'main', threadId: 'atlas', payload: { headers } }] }
      if (!url.pathname.endsWith('/drafts') || init?.method !== 'POST') throw new Error('Unexpected request')
      const { raw, threadId } = JSON.parse(String(init.body)).message
      writes.push({ threadId, mime: Buffer.from(raw, 'base64url').toString() })
      return { id: 'draft', message: { id: 'message', threadId: threadId ?? 'message' } }
    },
    async (context) => {
      const files = ['Atlas report.pdf', 'Chart.png'].map((name) => path.join(context.config.DIR_STATE, name))
      await writeFile(files[0]!, 'mock report')
      await writeFile(files[1]!, 'mock chart')
      const common = { body: 'See both files.', attachments: files, noOpen: true, cc: undefined, account: undefined }
      const args = { ...common, to: 'sam@example.com', bcc: undefined, subject: 'Atlas' }
      const reply = { body: common.body, attachments: files, noOpen: true, thread: 'atlas' }
      const review = new GmailDraftFiles()
      const card = new BufferedOutput()
      const tool = 'google_email_draft_reply'
      const cached = spyOn(manifest, 'getManifest').mockResolvedValue({
        version: 2,
        commands: {
          core: [
            {
              name: 'google:email:draft:reply',
              file: new URL('../reply.ts', import.meta.url).pathname,
              description: '',
              flags: [],
              aiChatTool: true,
            },
          ],
          local: [],
          global: [],
        },
      })
      let changed, result, replay
      try {
        const tools = await createNotebookTools(new CommandService(context), { gmailDraftFiles: review })
        const { execute } = tools[tool] as { execute: (input: typeof reply) => Promise<{ success: boolean }> }
        const format = review.formatter(tool, getApprovalFormatter(tool))!
        await format(reply, card, context)
        await writeFile(files[1]!, 'other data')
        changed = await execute(reply)
        await format(reply, card, context)
        result = await execute(reply)
        replay = await execute(reply)
      } finally {
        cached.mockRestore()
      }
      const next = await new DraftNew().run(commandArgs(context, args))
      const linked = path.join(context.config.DIR_STATE, 'linked.pdf')
      await symlink(files[0]!, linked)
      const invalid: boolean[] = []
      for (const attachments of [[...files, linked], [...files, linked + '.missing'], Array(11).fill(files[0])]) {
        const refused = await new DraftNew().run(commandArgs(context, { ...args, attachments }))
        invalid.push(refused.ok)
      }
      const lines = card.getLogs().join('\n')
      assert({
        given: 'a changed file after review, a fresh approval, a new draft and invalid file lists',
        should: 'write both original files only on complete requests and keep every write in Drafts',
        actual: [
          [DraftNew, DraftReply, DraftUpdate].map(
            (task) => commandDescriptionToSchema(task.description).properties.attachments?.type,
          ),
          files.every((file) => lines.includes(file)),
          lines.includes('sam@example.com'),
          changed.success,
          result.success,
          replay.success,
          next.ok,
          invalid,
          writes.map(({ threadId, mime }) => [
            threadId,
            mime.includes('In-Reply-To: <atlas@example.com>'),
            mime.includes('filename="Atlas report.pdf"'),
            mime.includes('filename="Chart.png"'),
            mime.includes(Buffer.from('other data').toString('base64')),
            mime.includes(context.config.DIR_STATE),
          ]),
        ],
        expected: [
          ['array', 'array', 'array'],
          true,
          true,
          false,
          true,
          false,
          true,
          [false, false, false],
          [
            ['atlas', true, true, true, true, false],
            [undefined, false, true, true, true, false],
          ],
        ],
      })
    },
  )
})

test('Gmail rewrites preserve existing attachments and add only requested files', async () => {
  const writes: string[] = []
  let intact = true
  await withGmail(
    (url, init) => {
      if (url.pathname.endsWith('/messages/msg/attachments/part')) return { data: intact ? 'BAUG' : 'BA' }
      if (!url.pathname.endsWith('/drafts/draft')) throw new Error('Unexpected request')
      if (init?.method === 'PUT') {
        const { raw, threadId } = JSON.parse(String(init.body)).message
        writes.push(threadId + '\n' + Buffer.from(raw, 'base64url').toString())
        return { id: 'draft', message: { id: 'updated', threadId } }
      }
      return {
        id: 'draft',
        message: {
          id: 'msg',
          threadId: 'atlas',
          payload: {
            headers: [
              ...headers,
              { name: 'In-Reply-To', value: '<original@example.com>' },
              { name: 'Bcc', value: 'copy@example.com' },
            ],
            parts: [
              { filename: 'First.png', mimeType: 'image/png', body: { size: 3, data: 'AQID' } },
              { filename: 'Second.pdf', mimeType: 'application/pdf', body: { size: 3, attachmentId: 'part' } },
            ],
          },
        },
      }
    },
    async (context) => {
      const extra = path.join(context.config.DIR_STATE, 'Notes.txt')
      await writeFile(extra, 'Notes')
      const run = (attachments?: string[]) =>
        new DraftUpdate().run(
          commandArgs(context, {
            draftId: 'draft',
            body: 'Revised text.',
            noOpen: true,
            to: undefined,
            account: undefined,
            subject: undefined,
            attachments,
          }),
        )
      const text = await run()
      const more = await run([extra])
      intact = false
      const refused = await run()
      assert({
        given: 'Gmail supplies one file directly and another via its attachment endpoint',
        should: 'retain both when editing and appending, and avoid replacing the draft after an incomplete download',
        actual: [
          text.ok,
          more.ok,
          refused.ok,
          writes.map((mime) => [
            mime.startsWith('atlas\n'),
            mime.includes('Bcc: copy@example.com'),
            mime.includes('In-Reply-To: <original@example.com>'),
            mime.includes('\r\nAQID\r\n'),
            mime.includes('\r\nBAUG\r\n'),
            [...mime.matchAll(/filename="([^"]+)"/g)].map((m) => m[1]),
          ]),
        ],
        expected: [
          true,
          true,
          false,
          [
            [true, true, true, true, true, ['First.png', 'Second.pdf']],
            [true, true, true, true, true, ['First.png', 'Second.pdf', 'Notes.txt']],
          ],
        ],
      })
    },
  )
})
