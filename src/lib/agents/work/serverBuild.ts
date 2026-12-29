import { join } from 'node:path'
import { z } from 'zod'
import { appManifest } from '#lib/agents/appRegistry.ts'
import { atomicWrite, hash } from '#lib/outbox/files.ts'
import { AppSlug } from '#lib/views/schema.ts'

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
