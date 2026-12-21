import { Buffer } from 'node:buffer'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { DownloadChecks } from '#lib/browser/task/downloads.ts'
import type { GoogleClient } from '#lib/google/client.ts'
import { agreementPdf } from '#lib/legalReview/testHelpers.ts'
import { assert, test } from '#test'
import { prepareExportReply, type DraftHost } from './draft.ts'
import { digest } from './files.ts'
import { LocalBlock } from './mac/protocol.ts'
import { runComputerTask, singleArtifact } from './runner.ts'

const req = {
  account: 'owner@example.com',
  to: 'jane@example.com',
  threadId: 'ab',
  messageId: '12',
  body: 'The report is attached.',
  exportCall: 'call-2',
  documentId: 'Atlas',
  revision: '7',
}
const header = (name: string, value: string) => ({ name, value })
test('a reviewed export reaches only its unsent reply and cannot be blindly repeated', async () => {
  for (const scenario of [
    'ok',
    'wrong recipient',
    'changed revision',
    'wrong account',
    'decline',
    'lost reply',
    'replaced',
    'swapped attachment',
    'wrong thread',
    'sent',
    'bcc',
  ]) {
    const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'sky-draft-')))
    try {
      const file = path.join(directory, 'Atlas.pdf')
      const bytes = Buffer.from(agreementPdf('Atlas revision 7'))
      const artifact = await collectAndExport(directory, bytes)
      const request = scenario === 'changed revision' ? { ...req, revision: '8' } : req
      const posted: string[] = []
      const client = {
        email: req.account,
        getJson: async (url: string) =>
          url.includes('/threads/')
            ? {
                messages: [
                  {
                    id: '12',
                    threadId: 'ab',
                    labelIds: ['INBOX'],
                    payload: {
                      headers: [
                        header('From', scenario === 'wrong recipient' ? 'someone@example.com' : req.to),
                        header('Message-ID', '<test@example.com>'),
                        header('Subject', 'Report'),
                      ],
                    },
                  },
                ],
              }
            : {
                id: 'draft-1',
                message: {
                  id: '34',
                  threadId: scenario === 'wrong thread' ? 'cd' : 'ab',
                  labelIds: scenario === 'sent' ? ['SENT'] : ['DRAFT'],
                  payload: {
                    headers: [
                      header('From', scenario === 'wrong account' ? 'another@example.com' : req.account),
                      header('To', req.to),
                      header('In-Reply-To', '<test@example.com>'),
                      header('Subject', 'Re: Report'),
                      ...(scenario === 'bcc' ? [header('Bcc', 'jane@example.com')] : []),
                    ],
                    parts: [
                      {
                        mimeType: 'text/html',
                        body: { data: Buffer.from('<p>The report is attached.</p>').toString('base64url') },
                      },
                      {
                        mimeType: 'application/pdf',
                        filename: 'Atlas.pdf',
                        body: {
                          data: (scenario === 'swapped attachment' ? Buffer.from('wrong') : bytes).toString(
                            'base64url',
                          ),
                        },
                      },
                    ],
                  },
                },
              },
        postJson: async (
          url: string,
          body: { message: { raw: string; threadId: string } },
          options: { retryTransient: boolean },
        ) => {
          posted.push(url)
          const mime = Buffer.from(body.message.raw, 'base64url').toString()
          if (
            !mime.includes('Content-Disposition: attachment; filename="Atlas.pdf"') ||
            !mime.replace(/\r\n/g, '').includes(bytes.toString('base64')) ||
            body.message.threadId !== 'ab' ||
            options.retryTransient !== false
          )
            throw new Error('Incorrect draft.')
          if (scenario === 'lost reply') throw new Error('Disconnected')
          return { id: 'draft-1', message: { id: '34', threadId: 'ab' } }
        },
      } as unknown as GoogleClient
      const host: DraftHost = {
        directory,
        callId: 'chat-a',
        signal: new AbortController().signal,
        enabled: () => true,
        client: async () => client,
        driver: {
          select: async () => {
            if (scenario === 'decline') throw new LocalBlock('Declined.')
            if (scenario === 'replaced') await writeFile(file, 'other')
            return {
              selected: { app: 'Sky', window: 'Test', answer: 'Reviewed' },
              close: () => {},
              perform: async () => {
                throw new Error()
              },
            }
          },
        },
      }
      const a = await prepareExportReply(request, artifact, host)
      const b = await prepareExportReply(request, artifact, { ...host, callId: 'chat-b' })
      const before = ['wrong recipient', 'decline', 'replaced', 'changed revision'].includes(scenario)
      const outcome = before ? 'blocked' : scenario === 'ok' ? 'completed' : 'partial'
      assert({
        given: scenario,
        should: 'check account, reply, attachment bytes and draft state without a send or duplicate POST',
        actual: [a.outcome, b.outcome, posted.length, posted.every((u) => u.endsWith('/drafts')), !!a.url],
        expected: [outcome, outcome, before ? 0 : 1, true, scenario === 'ok'],
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
})
async function collectAndExport(directory: string, bytes: Buffer) {
  const origin = 'https://portal.example.com'
  const report = 'Atlas revision 7'
  const name = 'Atlas.txt'
  const source = path.join(directory, name)
  const checks = new DownloadChecks(directory, 'Download Atlas', {
    origin,
    documentId: 'Atlas',
    revision: '7',
    format: 'text',
  })
  await checks.observe({})
  await writeFile(source, report)
  await checks.observe({ downloads: [{ name, digest: digest(report), origin }] })
  const result = await checks.verify({ outcome: 'completed', report: 'Downloaded.' })
  const input = singleArtifact({ ...result, files: [source], success: true }, 'download')
  const exported = await runComputerTask(
    {
      objective: 'Export the approved report',
      action: 'export',
      documentId: 'Atlas',
      revision: '7',
      output: 'Atlas.pdf',
      downloadCall: 'browser-1',
    },
    {
      callId: req.exportCall,
      directory,
      desktop: directory,
      permissions: () => ({ inspect: true, background: true }),
      download: (id) => (id === 'browser-1' ? input : undefined),
      driver: {
        select: async (request) => {
          if (request.action !== 'export' || request.inputFile !== source || request.inputDigest !== digest(report))
            throw new Error()
          return {
            selected: {
              app: 'TextEdit',
              window: name,
              answer: 'Atlas',
              digest: digest(report),
              textDigest: digest(report),
              revision: '7',
            },
            perform: async () => ({ answer: 'Rendered.', pdf: bytes.toString('base64') }),
            authorizePublication: async () => {},
            close: () => {},
          }
        },
      },
    },
  )
  const pdf = singleArtifact(JSON.parse(JSON.stringify(exported)), 'export')
  if (!pdf || pdf.document?.origin !== origin) throw new Error('Missing export receipt')
  return pdf
}
