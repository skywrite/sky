import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { AgentError, type AgentsHost } from '#lib/agents/host.ts'
import { agentKey } from '#lib/agents/types.ts'
import type { Tailnet } from '#lib/tailscale/identity.ts'
import { CollectionError, facets, matches } from './catalog.ts'
import { connectionPage } from './connection.ts'
import { candidates } from './discovery.ts'
import { evidenceStore } from './evidence.ts'
import { interpret, type QueryModel } from './interpret.ts'
import { copyProjectFile } from './projectFile.ts'
import { interviewContext, purposeSearch, type Judge } from './purpose.ts'
import { QueryError } from './query.ts'
import { mediaResponse, part, playback, player, readPart } from './recordings.ts'
import { digest, packet, replica, mediaKey } from './replica.ts'
import {
  CollectionStore,
  filterSchema,
  type ProjectDocuments,
  impact,
  recipient,
  sameRecipient,
  must,
  projected,
  review,
  saveSchema,
  selection,
  shareSchema,
  type Setup,
} from './store.ts'
import { agentSync } from './sync.ts'
import { followUpSeparator, savedRequest } from './types.ts'

const query = filterSchema.extend({
  q: z.string().trim().max(500),
  limit: z.number().int().min(1).max(50000),
  field: z.enum(facets).optional(),
  browse: z.boolean().optional(),
  project: z.string().max(500).optional(),
})
const searchText = z
  .strictObject({
    q: z.string().trim().min(1).max(500),
    history: z
      .array(
        z.strictObject({
          request: z.string().trim().min(1).max(500),
          graphql: z.string().trim().min(1).max(4096),
        }),
      )
      .max(Math.floor(500 / (followUpSeparator.length + 1)))
      .default([]),
  })
  .refine(({ q, history }) => {
    const length = savedRequest(q, history).length
    return length >= 3 && length <= 500
  })
const action = z.strictObject({
  id: digest.or(z.string().regex(/^[a-f0-9]{48}$/)),
  action: z.enum(['change', 'allow', 'skip', 'revoke']),
  mode: selection.shape.mode.optional(),
  recordings: z.boolean().optional(),
  document: z.string().optional(),
  documents: z
    .array(z.strictObject({ id: z.string(), revision: digest }))
    .min(1)
    .max(100000)
    .optional(),
})
export function collections(
  options: Setup & {
    host?: AgentsHost
    activeProject?: (id: string) => Promise<boolean>
    judge?: Judge
    queryModel?: QueryModel
    tailnet?: () => Promise<Tailnet | null>
  },
) {
  const { host } = options
  const store = new CollectionStore(options)
  const sync = agentSync(store, host)
  const search = purposeSearch(store, options.judge)
  const guest = () => host?.identity()
  const tailnet = async () => options.tailnet?.().catch(() => null)
  const routes = new Hono()
  const inbox = replica(options)
  const relay = player()
  const evidence = evidenceStore(store, guest)
  routes.onError((err, c) => {
    if (err instanceof z.ZodError || err instanceof SyntaxError)
      return c.json({ message: 'Check the collection name, filters and sharing options, then retry.' }, 400)
    if (err instanceof AgentError || err instanceof CollectionError || err instanceof QueryError)
      return c.json({ message: err.message }, 409)
    return c.json(
      {
        message: 'Could not read or save Collections. Check the notebook folders and sharing settings, then try again.',
      },
      500,
    )
  })
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  routes.use(
    '*',
    bodyLimit({
      maxSize: 48 * 1024 * 1024,
      onError: (c) => c.json({ message: 'The collection request is too large. Choose fewer documents.' }, 413),
    }),
  )
  routes.get('/', async (c) => {
    const overview = await store.overview()
    if (overview.collections.some((c) => c.access.some((g) => g.email))) {
      const network = await tailnet()
      if (network)
        for (const c of overview.collections)
          for (const g of c.access) if (g.invite) g.link = 'https://' + network.host + '/shared/' + g.invite
    }
    return c.json({ ...overview, guest: !!guest() })
  })
  routes.get('/recipients', async (c) => {
    if (guest()) return c.notFound()
    const [network, report] = await Promise.all([tailnet(), host?.list()])
    return c.json({
      tailnet: network?.host,
      agents: report?.agents.map(({ key, name, role }) => ({ key, name, role })) ?? [],
    })
  })
  routes.post('/search', async (c) => {
    const { q, field, browse, limit, project, ...filter } = query.parse(await c.req.json())
    const children = filter.children?.length ? (await store.read()).collections : []
    return c.json(await matches(await store.catalog(), filter, q, limit, field, browse, project, children))
  })
  routes.post('/discover', async (c) => {
    if (guest()) return c.notFound()
    const filter = filterSchema.parse(await c.req.json())
    try {
      return c.json(await search.discover(filter, c.req.raw.signal))
    } catch (e) {
      if (e instanceof CollectionError) throw e
      return c.json(
        {
          message:
            'Sky could not check these documents. Your selection is unchanged. Check the model settings and retry.',
        },
        503,
      )
    }
  })
  routes.post('/suggest', async (c) => {
    const { q } = z.strictObject({ q: z.string().max(16000) }).parse(await c.req.json())
    const { hints, keys } = candidates((await store.catalog()).sources, q, options.scores)
    return c.json(
      hints
        .filter((h) => ['project', 'tag', 'series', 'channel'].includes(h.kind))
        .slice(0, 3)
        .map((h) => ({ kind: h.kind, label: keys.get(h.key), count: h.count })),
    )
  })
  routes.post('/interpret', async (c) => {
    const { q, history } = searchText.parse(await c.req.json())
    try {
      const plan = await interpret(
        q,
        c.req.raw.signal,
        options.queryModel,
        candidates((await store.catalog()).sources, savedRequest(q, history), options.scores),
        history,
      )
      return c.json({ plan })
    } catch {
      return c.json({ message: 'Sky could not build a notebook query. Search as typed or retry.' }, 503)
    }
  })
  const id = z.string().min(1).max(4096)
  const doc = z.strictObject({ id, revision: digest.optional(), reprocess: z.boolean().optional() })
  routes.post('/document', async (c) => c.json(await evidence.open(doc.parse(await c.req.json()))))
  routes.post('/inspect', async (c) =>
    c.json(
      await evidence.inspect(
        doc
          .extend({ revision: digest, index: z.number().int().nonnegative(), read: z.boolean() })
          .parse(await c.req.json()),
      ),
    ),
  )
  routes.post('/cite', async (c) => {
    await evidence.cite(doc.extend({ revision: digest }).parse(await c.req.json()))
    return c.json({ ok: true })
  })
  routes.get('/recording', async (c) => {
    const input = z.strictObject({ id, revision: digest, name: id }).parse(c.req.query())
    const row = must(
      (await store.catalog(true)).sources.find(
        (s) => s.item.id === input.id && s.revision === input.revision && s.item.recordings.includes(input.name),
      ),
      'Recording changed or unavailable. Open the latest source.',
    )
    const key = mediaKey(row, input.name)
    return mediaResponse(playback(key, c.req.header('range')), async (part) => {
      const current = (await store.catalog()).sources.find(
        (s) => s.item.id === input.id && s.revision === input.revision,
      )
      return current ? readPart(store.options.data, [{ source: current, play: true }], part) : null
    })
  })
  routes.get('/original', async (c) => {
    const input = z.strictObject({ id, revision: digest, name: id }).parse(c.req.query())
    const bytes = await evidence.original(input.id, input.revision, input.name)
    c.header('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(input.name))
    c.header('X-Content-Type-Options', 'nosniff')
    return c.body(new Uint8Array(bytes), 200, { 'Content-Type': 'application/octet-stream' })
  })
  routes.post('/history', async (c) => {
    if (guest()) return c.notFound()
    const input = z
      .strictObject({ id, approve: digest.optional(), refresh: z.boolean().optional() })
      .parse(await c.req.json())
    return c.json(await evidence.history(input.id, input.approve, input.refresh))
  })
  routes.post('/gap', async (c) => {
    if (guest()) return c.notFound()
    const input = z
      .strictObject({ id, label: z.string().trim().min(1).max(240), remove: z.boolean() })
      .parse(await c.req.json())
    await evidence.gap(input.id, input.label, input.remove)
    return c.json({ ok: true })
  })
  routes.post('/project/file', async (c) => {
    if (guest()) return c.notFound()
    const origin = c.req.header('Origin')
    if (!origin || origin !== new URL(c.req.url).origin || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ message: 'Open Projects on your own Sky to copy a file.' }, 403)
    const file = (await c.req.formData()).get('file')
    if (!(file instanceof File)) return c.json({ message: 'Choose a file to copy to Library.' }, 400)
    return c.json(await copyProjectFile(options, file))
  })
  routes.post('/project/setup', async (c) => {
    if (guest()) return c.notFound()
    const input = z
      .strictObject({ project: id.max(96).regex(/^[a-zA-Z0-9_-]+$/), name: id.max(200) })
      .parse(await c.req.json())
    return c.json(await store.ensureProject(input.project, input.name))
  })
  routes.post('/project', async (c) => {
    if (guest()) return c.notFound()
    const input = z
      .strictObject({ project: id, id: id.optional(), remove: z.boolean().optional() })
      .parse(await c.req.json())
    return c.json(await evidence.project(input.project, input.id, input.remove))
  })
  routes.post('/impact', async (c) => {
    const input = saveSchema.parse(await c.req.json())
    const state = await store.read()
    const old = must(state.collections.find((r) => r.id === input.id && r.revision === input.revision))
    return c.json(await impact(state, await store.catalog(true), old, input))
  })
  routes.post('/audit', async (c) => {
    if (guest()) return c.notFound()
    const { id: key } = z.strictObject({ id }).parse(await c.req.json())
    return c.json((await store.read()).history.filter((e) => e.collection === key).reverse())
  })
  routes.post('/overlap', async (c) => {
    if (guest()) return c.notFound()
    const { id: key } = z.strictObject({ id }).parse(await c.req.json())
    const state = await store.read()
    const grant = must(state.grants.find((g) => g.id === key))
    const who = grant.agent ? { agent: grant.agent } : { name: grant.name, email: must(grant.email) }
    const all = await store.catalog()
    const ids = new Set((await projected(state, all, (g) => g === grant)).map((r) => r.source.item.id))
    const remaining: { name?: string; items: import('./types.ts').Item[] }[] = []
    for (const g of state.grants.filter((g) => g !== grant && sameRecipient(g, who))) {
      const items = (await projected(state, all, (o) => o === g)).map((r) => r.source.item).filter((i) => ids.has(i.id))
      if (items.length) remaining.push({ name: state.collections.find((c) => c.id === g.collection)?.name, items })
    }
    return c.json(remaining)
  })
  routes.post('/save', async (c) => {
    const result = await store.save(saveSchema.parse(await c.req.json()))
    sync.schedule()
    return c.json(result)
  })
  routes.post('/remove', async (c) => {
    const input = z.strictObject({ id: z.string(), revision: z.string() }).parse(await c.req.json())
    await store.remove(input.id, input.revision)
    sync.schedule()
    return c.json({ ok: true })
  })
  routes.post('/review', async (c) => {
    const { who, ...input } = selection.extend({ who: recipient.optional() }).parse(await c.req.json())
    return c.json(await review(await store.read(), await store.catalog(), input, who))
  })
  routes.post('/share', async (c) => {
    if (guest()) return c.notFound()
    const input = shareSchema.parse(await c.req.json())
    const who = input.recipient
    const network =
      'agent' in who
        ? undefined
        : must(
            (await tailnet())?.host,
            'Connect this Sky to Tailscale and enable Tailscale Serve for Sky, then retry. Nothing was shared.',
          )
    const result =
      'agent' in who
        ? await must(host, 'Choose a registered agent.').withAgent(who.agent, ({ name }) =>
            store.share(input, who, name),
          )
        : await store.share(input, who, who.name)
    sync.schedule()
    const grant = (await store.read()).grants.find((g) => g.id === result.ids[0])
    return c.json({ link: network && grant?.invite ? 'https://' + network + '/shared/' + grant.invite : undefined })
  })
  routes.post('/shared-documents', async (c) => {
    if (guest()) return c.notFound()
    const { id } = z.strictObject({ id: action.shape.id }).parse(await c.req.json())
    const state = await store.read()
    return c.json((await projected(state, await store.catalog(), (g) => g.id === id)).map(({ source }) => source.item))
  })
  routes.post('/access', async (c) => {
    if (guest()) return c.notFound()
    await store.access(action.parse(await c.req.json()))
    sync.schedule()
    return c.json({ ok: true })
  })
  routes.post('/sync', async (c) => {
    await sync.refresh()
    return c.json({ ok: true })
  })
  routes.post('/receive/:action', async (c) => {
    const identity = guest()
    if (!identity) return c.notFound()
    const agent = identity.folder ?? agentKey(identity.name)
    const { body } = z.object({ agent: z.literal(agent), body: z.unknown() }).parse(await c.req.json())
    const header = { agent, protocol: 1 }
    switch (c.req.param('action')) {
      case 'hello':
        return c.json({ ...header, inventory: (await inbox.load()).map(({ id, revision }) => ({ id, revision })) })
      case 'prune':
        await inbox.prune(z.array(digest).parse(body))
        break
      case 'put':
        await inbox.put(packet.parse(body))
        break
      case 'poll':
        return c.json({ ...header, request: await relay.wait() })
      case 'answer': {
        const { id, value } = z.object({ id: z.uuid(), value: part.nullable() }).parse(body)
        relay.deliver(id, value)
        break
      }
      default:
        return c.notFound()
    }
    return c.json(header)
  })
  routes.get('/play/:key', async (c) => {
    if (!guest()) return c.notFound()
    const request = playback(c.req.param('key'), c.req.header('range'))
    if (!(await inbox.load()).some((r) => r.playback.includes(request.key)))
      return c.text('Playback is unavailable for this recording.', 403)
    return mediaResponse(request, relay.ask)
  })
  return {
    routes,
    reviewContext: evidence.reviewContext,
    async projectEvidence(project: string) {
      return guest() ? [] : evidence.project(project)
    },
    context: (input: Parameters<typeof interviewContext>[1]) =>
      !options.store && !input.documents?.include.length && !input.documents?.children?.length
        ? Promise.resolve({ sources: [], limited: true })
        : interviewContext(store, input),
    async ensureProject(project: string, title: string, documents?: ProjectDocuments, reference?: string) {
      if (!guest()) await store.ensureProject(project, title, documents, reference)
    },
    connections: connectionPage(store, async () => (await tailnet()) ?? null),
    start() {
      const stop = host ? sync.start() : undefined
      const controller = new AbortController()
      let running = false
      const refresh = async () => {
        if (guest() || running) return
        running = true
        try {
          const { collections } = await store.read()
          for (const row of collections) {
            if (controller.signal.aborted) return
            if (!row.purpose) continue
            try {
              await search.refresh(row, controller.signal, options.activeProject ?? (async () => false))
            } catch {
              // Keep the last successful definition. Retry on the next pass, never change a grant.
              if (!controller.signal.aborted)
                console.warn('Could not refresh a collection. Retry from Edit collection.')
            }
          }
        } finally {
          running = false
        }
      }
      const timer = setInterval(
        () => void refresh().catch(() => console.warn('Could not read collections for refresh.')),
        300000,
      )
      timer.unref?.()
      return () => {
        controller.abort()
        clearInterval(timer)
        stop?.()
      }
    },
    removeAgent: sync.removeAgent,
  }
}
