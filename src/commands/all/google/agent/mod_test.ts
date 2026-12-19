import { spyOn } from 'bun:test'
import { runToolCommand } from '#commands/lib/chat/notebookTools.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import { saveOAuthClient, saveAccountTokens } from '#lib/google/mod.ts'
import { assert, test } from '#test'
import GoogleAgentTask from './mod.ts'

test('google_agent routes Apps Script links to read-only metadata before starting the model', async () => {
  const context = CommandContext.test(config)
  await saveOAuthClient(context.secrets, { clientId: 'mock', clientSecret: 'mock' })
  await saveAccountTokens(context.secrets, 'jane@example.com', { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const tasks = new CommandService(context)
  const get = spyOn(tasks, 'get').mockResolvedValue(GoogleAgentTask)
  const requests: string[] = []
  const http = spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    requests.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`)
    if (url.pathname === '/drive/v3/files') return Response.json({ files: [] })
    return Response.json({ error: { message: 'Request had insufficient authentication scopes.' } }, { status: 403 })
  }) as typeof fetch)
  try {
    const file = 'https://script.google.com/a/macros/example.com/s/atlas-app/exec?token=sample'
    const run = (scriptId?: string) =>
      runToolCommand(
        tasks,
        { commandName: 'google:agent', toolName: 'google_agent' },
        { mission: 'Explain this web app', file, scriptId, readOnly: true },
      )
    const missing = await run()
    const blocked = await run('https://script.google.com/home/projects/atlas-script/edit')
    assert({
      given: 'the web app link alone and then a project hint on a connection missing the new scopes',
      should: 'ask for the editor link or reconnection and never invoke the script or send its parameters',
      actual: [
        await GoogleAgentTask.needsApprovalFor({ file }),
        String(missing.error).includes('ask the owner'),
        String(blocked.error).includes('google:auth'),
        JSON.stringify([missing, blocked]).includes('token=sample'),
        requests,
      ],
      expected: [
        false,
        true,
        true,
        false,
        [
          'GET www.googleapis.com/drive/v3/files',
          'GET script.googleapis.com/v1/projects/atlas-script/deployments/atlas-app',
        ],
      ],
    })
  } finally {
    http.mockRestore()
    get.mockRestore()
  }
})
