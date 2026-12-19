import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { assert, test } from '#test'
import { parseScriptLink, scriptProjectId, resolveScriptTarget, scriptError, SCRIPT_MIME } from './appsScript.ts'
import { GoogleClient, GoogleApiError } from './client.ts'
import { saveAccountTokens } from './tokens.ts'

const APP = 'https://script.google.com/a/macros/example.com/s/atlas-deployment/exec'
const EDITOR = 'https://script.google.com/home/u/0/projects/atlas-project/edit'

async function setup(respond: (url: URL) => Response) {
  const requests: string[] = []
  const secrets = new TestSecretsProvider()
  const email = 'jane@example.com'
  await saveAccountTokens(secrets, email, { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const client = new GoogleClient({
    email,
    secrets,
    client: { clientId: 'mock', clientSecret: 'mock' },
    fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push(
        `${init?.method ?? 'GET'} ${url.host}${url.pathname}${url.searchParams.has('q') ? '?' + url.searchParams.get('q') : url.search}`,
      )
      return respond(url)
    }) as typeof fetch,
  })
  return { client, requests }
}

test('Apps Script URLs distinguish projects, published deployments and test links', () => {
  assert({
    given: 'editor, personal and domain web app URLs, a development link and lookalikes',
    should: 'retain only the ID of a recognized resource on the Google HTTPS host',
    actual: [
      EDITOR,
      'https://script.google.com/u/1/home/projects/atlas-project/edit#code',
      'https://script.google.com/d/atlas-project/edit',
      APP + '?access_token=sample',
      'https://script.google.com/macros/s/atlas-deployment/exec/detail',
      APP.replace('/exec', '/dev'),
      APP.replace('.com/', '.com.example.org/'),
      APP.replace('https:', 'http:'),
    ].map(parseScriptLink),
    expected: [
      { scriptId: 'atlas-project' },
      { scriptId: 'atlas-project' },
      { scriptId: 'atlas-project' },
      { deploymentId: 'atlas-deployment' },
      { deploymentId: 'atlas-deployment' },
      undefined,
      undefined,
      undefined,
    ],
  })
})

test('an executable link checks standalone project metadata only', async () => {
  const { client, requests } = await setup((url) => {
    if (url.pathname === '/drive/v3/files') return Response.json({ files: [{ id: 'other' }, { id: 'atlas-project' }] })
    if (url.pathname.includes('/other/')) return Response.json({}, { status: 404 })
    if (url.pathname.endsWith('/deployments/atlas-deployment'))
      return Response.json({
        deploymentId: 'atlas-deployment',
        deploymentConfig: { scriptId: 'atlas-project', versionNumber: 7 },
        entryPoints: [{ entryPointType: 'WEB_APP' }],
      })
    return Response.json({
      scriptId: 'atlas-project',
      title: 'Atlas',
      parentId: 'atlas-sheet',
      creator: { email: 'jane@example.com' },
    })
  })
  const target = await resolveScriptTarget(client, parseScriptLink(APP + '?token=sample')!)
  assert({
    given: 'a matching deployment on the second project',
    should: 'pin the version without calling /exec, executing a script or reading unrelated source',
    actual: { target, requests },
    expected: {
      target: {
        scriptId: 'atlas-project',
        title: 'Atlas',
        parentId: 'atlas-sheet',
        deployed: { deploymentId: 'atlas-deployment', versionNumber: 7 },
      },
      requests: [
        `GET www.googleapis.com/drive/v3/files?trashed = false and mimeType = '${SCRIPT_MIME}'`,
        'GET script.googleapis.com/v1/projects/other/deployments/atlas-deployment',
        'GET script.googleapis.com/v1/projects/atlas-project/deployments/atlas-deployment',
        'GET script.googleapis.com/v1/projects/atlas-project',
      ],
    },
  })
})

test('a bound project bypasses Drive and an unverified deployment cannot become HEAD', async () => {
  const failures: boolean[] = []
  for (const [deploymentId, scriptId, versionNumber, type] of [
    ['other', 'atlas-project', 7, 'WEB_APP'],
    ['atlas-deployment', 'other', 7, 'WEB_APP'],
    ['atlas-deployment', 'atlas-project', undefined, 'WEB_APP'],
    ['atlas-deployment', 'atlas-project', 7, 'EXECUTION_API'],
  ]) {
    const { client, requests } = await setup(() =>
      Response.json({
        deploymentId,
        deploymentConfig: { scriptId, versionNumber },
        entryPoints: [{ entryPointType: type }],
      }),
    )
    const result = await resolveScriptTarget(client, {
      scriptId: scriptProjectId(EDITOR),
      ...parseScriptLink(APP),
    }).catch(scriptError)
    failures.push(
      String(result).includes('Could not verify') &&
        requests.length === 1 &&
        requests[0]?.endsWith('/atlas-project/deployments/atlas-deployment'),
    )
  }
  assert({
    given: 'mismatched IDs, no version or a non-web deployment',
    should: 'stop after the requested deployment metadata',
    actual: failures,
    expected: [true, true, true, true],
  })
})

test('missing Apps Script access gives recovery steps', async () => {
  const { client, requests } = await setup(() => Response.json({ files: [] }))
  const missing = await resolveScriptTarget(client, parseScriptLink(APP)!).catch(scriptError)
  assert({
    given: 'an undiscoverable project or insufficient permissions',
    should: 'ask for the bound project, reconnection or API enablement',
    actual: [
      requests.length,
      String(missing).includes('Extensions → Apps Script'),
      scriptError(new GoogleApiError(403, EDITOR, 'Insufficient authentication scopes')).includes('google:auth'),
      scriptError(new GoogleApiError(403, EDITOR)).includes('home/usersettings'),
    ],
    expected: [1, true, true, true],
  })
})
