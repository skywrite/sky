import { GoogleApiError, type GoogleClient } from './client.ts'
import { escapeDriveQueryValue, listFiles } from './drive.ts'

export const SCRIPT_MIME = 'application/vnd.google-apps.script'
const PROJECTS = 'https://script.googleapis.com/v1/projects'
const PROJECT_HELP =
  'For a bound script, open Extensions → Apps Script in the parent file. If you only have the web app link, ask the owner for source access and the editor link or Script ID from Project Settings.'
const ID = /^[\w-]+$/

export interface ScriptRef {
  scriptId?: string
  deploymentId?: string
}

export interface ScriptProject {
  scriptId: string
  title: string
  parentId?: string
}

export interface ScriptTarget extends ScriptProject {
  deployed?: { deploymentId: string; versionNumber: number }
}

export interface ScriptFile {
  name: string
  type: 'SERVER_JS' | 'HTML' | 'JSON'
  source: string
  functionSet?: { values?: { name: string; parameters?: string[] }[] }
}

interface Deployment {
  deploymentId: string
  deploymentConfig?: { scriptId?: string; versionNumber?: number }
  updateTime?: string
  entryPoints?: {
    entryPointType: string
    webApp?: { entryPointConfig?: { access?: string; executeAs?: string } }
  }[]
}

// A web app URL is executable. Extract only the ID and never fetch or echo its query string.
export function parseScriptLink(input: string): ScriptRef | undefined {
  if (!URL.canParse(input)) return
  const url = new URL(input)
  if (url.origin !== 'https://script.google.com' || url.username || url.password) return
  const project =
    /^\/(?:u\/\d+\/)?(?:home\/(?:u\/\d+\/)?projects|d)\/([\w-]+)(?:\/(?:edit|settings|deployments))?\/?$/.exec(
      url.pathname,
    )
  if (project) return { scriptId: project[1]! }
  const app = /^\/(?:a\/macros\/[\w.-]+|macros)\/(?:u\/\d+\/)?s\/([\w-]+)\/exec(?:\/.*)?$/.exec(url.pathname)
  if (app) return { deploymentId: app[1]! }
}

export function scriptProjectId(input: string): string {
  const id = parseScriptLink(input)?.scriptId ?? input.trim()
  if (!ID.test(id))
    throw new Error(`Expected an Apps Script project. ${PROJECT_HELP} An /exec URL identifies a deployment.`)
  return id
}

export function findScriptProjects(client: GoogleClient, text?: string, limit = 10) {
  const filter = text ? ` and name contains '${escapeDriveQueryValue(text)}'` : ''
  return listFiles(client, { q: `trashed = false and mimeType = '${SCRIPT_MIME}'${filter}`, limit })
}

export function scriptError(err: unknown): string {
  if (err instanceof GoogleApiError) {
    if (err.status === 403) {
      if (/insufficient.*scope/i.test(err.message))
        return 'Connect Google again in Settings → Connections or run sky google:auth to grant read access to Apps Script projects and deployments.'
      return `Apps Script access was denied. Check project sharing, reconnect Google for the two Apps Script read permissions, and check the Apps Script API in the Cloud project and https://script.google.com/home/usersettings. ${PROJECT_HELP}`
    }
    if (err.status === 404)
      return `Google could not find this Apps Script project, deployment or version for this account. ${PROJECT_HELP}`
  }
  return err instanceof Error ? err.message : String(err)
}

async function getProject(client: GoogleClient, id: string): Promise<ScriptProject> {
  const { scriptId, title, parentId } = await client.getJson<ScriptProject>(`${PROJECTS}/${scriptProjectId(id)}`)
  if (scriptId !== id) throw new Error('Google returned a different script project. Stopped before reading any source.')
  return { scriptId, title, parentId }
}

async function matchDeployment(client: GoogleClient, id: string, deploymentId: string): Promise<ScriptTarget> {
  const deployment = await client.getJson<Deployment>(`${PROJECTS}/${scriptProjectId(id)}/deployments/${deploymentId}`)
  const config = deployment.deploymentConfig
  const versionNumber = config?.versionNumber
  if (
    deployment.deploymentId !== deploymentId ||
    (config?.scriptId && config.scriptId !== id) ||
    !deployment.entryPoints?.some((point) => point.entryPointType === 'WEB_APP') ||
    !versionNumber ||
    !Number.isSafeInteger(versionNumber) ||
    versionNumber < 1
  ) {
    throw new Error(
      `Could not verify a numbered web app deployment in project ${id}. Editor code cannot establish what is deployed.`,
    )
  }
  return { ...(await getProject(client, id)), deployed: { deploymentId, versionNumber } }
}

export async function resolveScriptTarget(client: GoogleClient, ref: ScriptRef): Promise<ScriptTarget> {
  const { scriptId, deploymentId } = ref
  if (deploymentId === undefined) {
    if (!scriptId) throw new Error(PROJECT_HELP)
    return getProject(client, scriptId)
  }
  if (!ID.test(deploymentId)) throw new Error('Invalid Apps Script deployment ID.')
  if (scriptId) return matchDeployment(client, scriptId, deploymentId)

  // Google has no deployment → project lookup. Check metadata only, with a bounded Drive search.
  const candidates = await findScriptProjects(client, undefined, 20)
  let denied: GoogleApiError | undefined
  for (const candidate of candidates) {
    try {
      return await matchDeployment(client, candidate.id, deploymentId)
    } catch (err) {
      if (err instanceof GoogleApiError && err.status === 404) continue
      if (err instanceof GoogleApiError && err.status === 403 && !/insufficient.*scope/i.test(err.message)) {
        denied ??= err
        continue
      }
      throw err
    }
  }
  if (denied) throw denied
  throw new Error(
    `Could not match this /exec link among ${candidates.length} recent standalone Apps Script projects in Drive on ${client.email}. The URL identifies a deployment. The app was not run and no source was read. ${PROJECT_HELP}`,
  )
}

export async function listScriptDeployments(client: GoogleClient, id: string, pageToken?: string) {
  const url = new URL(`${PROJECTS}/${scriptProjectId(id)}/deployments`)
  if (pageToken) url.searchParams.set('pageToken', pageToken)
  const page = await client.getJson<{ deployments?: Deployment[]; nextPageToken?: string }>(url.href)
  return {
    scriptId: id,
    deployments: (page.deployments ?? []).map(({ deploymentId, deploymentConfig, updateTime, entryPoints }) => ({
      deploymentId,
      versionNumber: deploymentConfig?.versionNumber,
      updateTime,
      entryPoints: entryPoints?.map((point) => ({ type: point.entryPointType, ...point.webApp?.entryPointConfig })),
    })),
    nextPageToken: page.nextPageToken,
  }
}

export async function getScriptFiles(client: GoogleClient, id: string, versionNumber?: number) {
  const url = new URL(`${PROJECTS}/${scriptProjectId(id)}/content`)
  if (versionNumber !== undefined) {
    if (!Number.isSafeInteger(versionNumber) || versionNumber < 1)
      throw new Error('Choose a positive script version number.')
    url.searchParams.set('versionNumber', String(versionNumber))
  }
  const content = await client.getJson<{ scriptId: string; files?: ScriptFile[] }>(url.href)
  if (content.scriptId !== id || !content.files?.length)
    throw new Error(`No verified Apps Script source for project ${id} at ${versionNumber ?? 'editor HEAD'}.`)
  return content.files
}
