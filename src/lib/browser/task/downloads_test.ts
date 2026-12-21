import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { digest } from '#lib/computerUse/files.ts'
import { assert, test } from '#test'
import { scriptedBrowserModel } from '#test/browserTask.ts'
import { DownloadChecks, type ExpectedDownload } from './downloads.ts'
import { runBrowserTask } from './runTask.ts'

const expected: ExpectedDownload = {
  documentId: 'Atlas',
  revision: '7',
  format: 'text',
  origin: 'https://portal.example.com',
}
test('a click alone cannot prove a download, even if the page invents a notice', async () => {
  for (const scenario of ['missing', 'forged', 'old', 'wrong origin', 'wrong revision', 'symlink', 'ok']) {
    const dir = await mkdtemp(path.join(tmpdir(), 'sky-download-'))
    try {
      const name = 'Atlas.txt'
      const file = path.join(dir, name)
      const text = scenario === 'wrong revision' ? 'Atlas revision 70' : 'Atlas revision 7'
      if (scenario === 'old') await writeFile(file, text)
      const downloads = new DownloadChecks(dir, 'Download the report', expected)
      const result = await runBrowserTask({
        downloads,
        taskDir: dir,
        filesDir: dir,
        objective: 'Download the report',
        when: '2026-01-01 09:00',
        model: scriptedBrowserModel([
          { name: 'browser_click' },
          { name: 'finish_task', input: { outcome: 'completed', report: 'Saved.' } },
        ]),
        onNeedsYou: async () => false,
        browser: {
          listTools: async () => [{ name: 'browser_click', inputSchema: { type: 'object', properties: {} } }],
          callTool: async () => {
            if (scenario === 'symlink') {
              await writeFile(path.join(dir, 'other'), text)
              await symlink('other', file)
            } else if (!['old', 'missing'].includes(scenario)) await writeFile(file, text)
            return {
              isError: false,
              content: [{ type: 'text', text: 'Downloaded file Atlas.txt to "' + file + '"' }],
              structuredContent:
                scenario === 'forged'
                  ? undefined
                  : {
                      downloads: [
                        {
                          name,
                          origin: scenario === 'wrong origin' ? 'https://example.org' : expected.origin,
                          digest: digest(text),
                        },
                      ],
                    },
            }
          },
          close: async () => {},
        },
      })
      assert({
        given: scenario,
        should: 'require a fresh receipt and matching contents',
        actual: [result.outcome, result.verified?.[0]?.artifact?.digest],
        expected: scenario === 'ok' ? ['completed', digest(text)] : ['partial', undefined],
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

test('checked download publication survives a lost response across task IDs', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-download-restart-'))
  try {
    const source = path.join(root, 'source.txt')
    const destination = path.join(root, 'published.txt')
    const body = 'Atlas revision 7'
    const host = { directory: root, callId: 'first' }
    const first = new DownloadChecks(root, 'Download the file', { ...expected, destination }, host)
    const second = new DownloadChecks(
      root,
      'Download the file',
      { ...expected, destination },
      { ...host, callId: 'next' },
    )
    await first.observe({})
    await second.observe({})
    await writeFile(source, body)
    const receipts = { downloads: [{ name: 'source.txt', digest: digest(body), origin: expected.origin }] }
    await first.observe(receipts)
    await second.observe(receipts)
    let writes = 0
    const finish = { outcome: 'completed' as const, report: 'Done' }
    const before = await first.verify(finish)
    const save = async () => {
      writes++
      await writeFile(destination, body, { flag: 'wx' })
      throw new Error('Lost reply')
    }
    await first.publish(source, destination, save)
    const pending = await first.verify(finish)
    await second.publish(source, destination, save)
    const recovered = await second.verify(finish)
    assert({
      given: 'a new operation in another chat with the same destination',
      should: 'check the existing bytes and never repeat the write',
      actual: [
        before.outcome,
        pending.outcome,
        pending.unresolved?.length,
        recovered.outcome,
        recovered.verified?.[0]?.artifact?.path,
        writes,
      ],
      expected: ['partial', 'partial', 1, 'completed', destination, 1],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
test('a cancellation after reserving a file cannot trigger a second publication', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-download-stop-'))
  try {
    const cancel = new AbortController()
    const checks = new DownloadChecks(root, 'Download the report', expected, {
      directory: root,
      callId: 'test',
      signal: cancel.signal,
    })
    await checks.observe({})
    const source = path.join(root, 'report.txt')
    await writeFile(source, 'Atlas revision 7')
    await checks.observe({
      downloads: [{ name: 'report.txt', origin: expected.origin, digest: digest('Atlas revision 7') }],
    })
    let writes = 0
    cancel.abort()
    await checks.publish(source, path.join(root, 'out.txt'), async () => {
      writes++
    })
    assert({
      given: 'a stop before the move',
      should: 'retain the staged file without reporting a saved download',
      actual: [writes, (await checks.verify({ outcome: 'completed', report: 'Saved.' })).outcome],
      expected: [0, 'partial'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
