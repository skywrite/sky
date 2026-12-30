import { join } from 'node:path'
import { z } from 'zod'
import { appManifest } from '#lib/agents/appRegistry.ts'
import { atomicWrite, hash } from '#lib/jobs/files.ts'
import { AppSlug } from '#lib/views/schema.ts'
import type { AssignmentWorkspace } from './assignmentWorkspace.ts'

// Only the builder supplies this binding. The public terminal tool accepts no app metadata.
const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const appBuild = z.strictObject({
  slug: AppSlug,
  key: z.string().regex(/^[a-f0-9]{16}$/),
  base: digest,
  request: digest,
  version: digest.optional(),
})
export type AppBuild = z.infer<typeof appBuild>

export const buildDirectory = ({ slug, key }: AppBuild) => 'app-' + slug + '-' + key

export async function readPreview(workspace: AssignmentWorkspace, app: AppBuild) {
  const file = buildDirectory(app)
  const stamp = await workspace.appFile(file + '.preview')
  const build = await readServerBuild((name) => workspace.appFile(file + '/' + name))
  if (stamp !== build.version || (app.version && app.version !== build.version))
    throw new Error('The app changed after testing. Preview the final files and interactions again.')
  return build
}

const bundle = appManifest.pick({ title: true, summary: true }).extend({
  files: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)).min(1),
})

export async function readServerBuild(read: (name: string) => Promise<string>) {
  const { title, summary, files } = bundle.parse(JSON.parse(await read('app.json')))
  if (!files.includes('server.ts')) throw new Error('Include server.ts in app.json files.')
  if (new Set(files).size !== files.length || files.some((file) => ['app.json', 'test.ts'].includes(file)))
    throw new Error('List each runtime file once. Keep app.json and test.ts out of files.')
  const sources: [string, string][] = []
  for (const file of files) sources.push([file, await read(file)])
  const test = await read('test.ts')
  if (!test.trim()) throw new Error('Supply a Playwright interaction check in test.ts.')
  const version = hash(JSON.stringify([title, summary, sources, test]))
  return { title, summary, sources, version }
}

export type ServerBuild = Awaited<ReturnType<typeof readServerBuild>>

/** Switch only the registration. The running version keeps its files and the app keeps its data directory. */
export async function registerBuild(
  local: string,
  slug: string,
  build: ServerBuild,
  workspace: string,
  workId?: string,
) {
  const root = join(local, 'app-servers')
  const release = join('releases', build.version)
  const spec = appManifest.parse({
    title: build.title,
    summary: build.summary,
    version: build.version,
    command: ['bun', join(release, 'server.ts')],
    workId,
    workspace,
  })
  const dir = join(root, AppSlug.parse(slug), release)
  for (const [name, code] of build.sources) await atomicWrite(join(dir, name), code)
  await atomicWrite(join(root, slug + '.json'), JSON.stringify(spec, null, 2), { sync: true })
  return { spec, revision: hash(JSON.stringify(spec)) }
}
