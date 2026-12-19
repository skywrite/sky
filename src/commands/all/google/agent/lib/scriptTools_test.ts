import { GoogleClient, saveAccountTokens } from '#lib/google/mod.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { assert, test } from '#test'
import { createScriptTools } from './scriptTools.ts'

const project = {
  scriptId: 'atlas-project',
  title: 'Atlas',
  parentId: 'atlas-sheet',
  deployed: { deploymentId: 'atlas-deployment', versionNumber: 7 },
}
const server = [
  'function doGet() { return totals(5) }',
  'function totals(rate) {',
  '  const tab = SpreadsheetApp.openById("atlas-sheet").getSheetByName("Budget")',
  '  const value = tab.getRange("C3").getValue()',
  '  // UrlFetchApp.fetch("https://ignored.example.org/")',
  '  const apiKey = "private-example"',
  '  UrlFetchApp.fetch("https://api.example.com/data?token=sample")',
  '  return value * rate',
  '}',
].join('\n')

async function setup() {
  const requests: string[] = []
  const log: string[] = []
  const secrets = new TestSecretsProvider()
  const email = 'jane@example.com'
  await saveAccountTokens(secrets, email, { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const client = new GoogleClient({
    email,
    secrets,
    client: { clientId: 'mock', clientSecret: 'mock' },
    fetchFn: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      requests.push(url.pathname + url.search)
      if (url.pathname.endsWith('/deployments'))
        return Response.json(
          url.searchParams.has('pageToken')
            ? { deployments: [] }
            : {
                deployments: [
                  {
                    deploymentId: 'atlas-deployment',
                    deploymentConfig: { versionNumber: 7 },
                    entryPoints: [
                      { entryPointType: 'WEB_APP', webApp: { entryPointConfig: { executeAs: 'USER_DEPLOYING' } } },
                    ],
                  },
                ],
                nextPageToken: 'one+two',
              },
        )
      const deployed = url.searchParams.get('versionNumber') === '7'
      return Response.json({
        scriptId: 'atlas-project',
        files: [
          { name: 'Code', type: 'SERVER_JS', source: deployed ? server : server.replace('totals(5)', 'totals(9)') },
          {
            name: 'Index',
            type: 'HTML',
            source: '<h1>Atlas</h1>\n<script>\ngoogle.script.run.withSuccessHandler(show).totals(3)\n</script>',
          },
          {
            name: 'appsscript',
            type: 'JSON',
            source: '{"runtimeVersion":"V8","dependencies":{"libraries":[{"userSymbol":"AtlasLib","version":"3"}]}}',
          },
          {
            name: 'Large',
            type: 'SERVER_JS',
            source: '//' + ' '.repeat(39978) + '\nconst password = "private-example";\nfunction next() {}',
          },
          {
            name: 'Partial',
            type: 'SERVER_JS',
            source: 'function incomplete(',
            functionSet: { values: [{ name: 'incomplete' }] },
          },
        ],
      })
    }) as typeof fetch,
  })
  return { requests, log, tools: createScriptTools(client, (line) => log.push(line), project) }
}

test('script review pins the deployed source separately from a changing editor', async () => {
  const { requests, tools, log } = await setup()
  const [outline, read] = await Promise.all([
    tools.get_script_outline.execute({}),
    tools.read_script.execute({ fileName: 'Code.gs' }),
  ])
  const latest = await tools.read_script.execute({ fileName: 'Code.gs', editorHead: true })
  const wrong = await tools.read_script.execute({ fileName: 'Code.gs', scriptId: 'other' })
  if (typeof outline === 'string' || typeof read === 'string' || typeof latest === 'string')
    throw new Error('Expected script files')
  assert({
    given: 'a deployed script and a newer draft with a different multiplier',
    should: 'read each revision once, label the draft separately, preserve function evidence and mask common secrets',
    actual: {
      requests,
      files: outline.files.map((f) => f.name),
      functions: outline.files[0]?.functions.map((fn) => fn.name),
      warnings: outline.files.at(-1)?.warnings.length,
      manifest: JSON.stringify(outline.manifest).includes('AtlasLib'),
      deployed: [read.deploymentId, read.revision, read.content.includes('totals(5)')],
      editor: [latest.deploymentId, latest.revision, latest.content.includes('totals(9)')],
      leaked: /private-example|token=sample/.test(JSON.stringify([outline, read, latest, log])),
      sourceLogged: log.join('').includes('totals'),
      otherProject: String(wrong).startsWith('Error:'),
    },
    expected: {
      requests: ['/v1/projects/atlas-project/content?versionNumber=7', '/v1/projects/atlas-project/content'],
      files: ['Code.gs', 'Index.html', 'appsscript.json', 'Large.gs', 'Partial.gs'],
      functions: ['doGet', 'totals'],
      warnings: 1,
      manifest: true,
      deployed: ['atlas-deployment', 7, true],
      editor: [undefined, 'editor HEAD', true],
      leaked: false,
      sourceLogged: false,
      otherProject: true,
    },
  })
})

test('a script dependency trace covers browser, server and spreadsheet calls', async () => {
  const { tools } = await setup()
  const report = await tools.inspect_script_dependencies.execute({})
  if (typeof report === 'string') throw new Error(report)
  assert({
    given: 'HTML calling a server function that reads Sheets and uses an external service',
    should: 'locate the server handler, literal inputs and host by file and line, skipping calls inside comments',
    actual: report.calls.filter((r) =>
      /^(?:SpreadsheetApp.openById|tab.getRange|UrlFetchApp.fetch|google.script.run.withSuccessHandler.totals)$/.test(
        r.call,
      ),
    ),
    expected: [
      { file: 'Code.gs', within: 'totals', line: 3, call: 'SpreadsheetApp.openById', arguments: ['atlas-sheet'] },
      { file: 'Code.gs', within: 'totals', line: 4, call: 'tab.getRange', arguments: ['C3'] },
      { file: 'Code.gs', within: 'totals', line: 7, call: 'UrlFetchApp.fetch', host: 'api.example.com' },
      {
        file: 'Index.html',
        within: '<top level>',
        line: 3,
        call: 'google.script.run.withSuccessHandler.totals',
        serverFunction: 'totals',
      },
    ],
  })
})

test('script page continuations stay on the same revision', async () => {
  const { tools, requests } = await setup()
  const first = await tools.read_script.execute({ fileName: 'Large.gs' })
  if (typeof first === 'string') throw new Error(first)
  const second = await tools.read_script.execute({ fileName: 'Large.gs', offset: first.end })
  if (typeof second === 'string') throw new Error(second)
  const page = await tools.list_deployments.execute({})
  if (typeof page === 'string') throw new Error(page)
  await tools.list_deployments.execute({ pageToken: page.nextPageToken })
  assert({
    given: 'a long source file with a password crossing the page break and a deployment page token',
    should: 'redact before paging and carry the token safely to the next list call',
    actual: [
      first.complete,
      second.complete,
      second.content.includes('next()'),
      (first.content + second.content).includes('private-example'),
      page.deployments[0]?.versionNumber,
      page.deployments[0]?.entryPoints?.[0]?.executeAs,
      requests,
    ],
    expected: [
      false,
      true,
      true,
      false,
      7,
      'USER_DEPLOYING',
      [
        '/v1/projects/atlas-project/content?versionNumber=7',
        '/v1/projects/atlas-project/deployments',
        '/v1/projects/atlas-project/deployments?pageToken=one%2Btwo',
      ],
    ],
  })
})
