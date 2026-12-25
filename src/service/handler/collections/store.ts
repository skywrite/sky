import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile, lstat } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { imageCreationStamp } from '#lib/notebook/imageName.ts'
import { slugify } from '#lib/string/mod.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { defaultTrashDir, trashFile } from '../attachments/keep.ts'
import { CollectionError, createCatalog, hash, members, type Catalog, type Source } from './catalog.ts'
import { prepareQuery } from './query.ts'
import { fieldNames } from './types.ts'
import type {
  Audit,
  Expansion,
  Restrictions,
  Item,
  Access,
  Definition,
  Grant,
  Recipient,
  Review,
  Saved,
  Selection,
  Summary,
} from './types.ts'

const text = z.string().trim().min(1).max(500)
const id = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[^./\\\0]+$/)
const paths = z.array(z.string().min(1).max(4096)).max(100000)
const rule = z.union([
  z.tuple([z.enum(fieldNames), text]),
  z.tuple([z.literal('query'), text, z.string().trim().min(1).max(4096)]),
])
export const filterSchema = z.strictObject({
  purpose: z.string().trim().max(1200).optional(),
  findings: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(4096),
        revision: z.string().regex(/^[a-f0-9]{64}$/),
        reason: z.string().trim().min(1).max(320),
        quote: z.string().trim().min(1).max(320),
      }),
    )
    .max(2000)
    .optional(),
  rules: z
    .array(rule)
    .max(50)
    .refine((items) => items.filter(([k]) => k === 'query').length <= 6),
  join: z.enum(['all', 'any']),
  include: paths,
  exclude: paths,
  searchFiles: z.boolean().optional(),
  children: z.array(id).max(200).optional(),
})
const fileChoices = z.array(z.tuple([z.string().min(1).max(4096), z.string().min(1).max(4096)])).max(100000)
const restrictions = {
  withheld: paths.optional(),
  allowFiles: fileChoices.optional(),
  hideFiles: fileChoices.optional(),
}
const definition = filterSchema.extend({
  name: text.max(90).regex(/^[^\r\n]+$/),
  description: z.string().trim().max(500),
})
const stored = definition.extend({ projectId: id.optional() })
export const projectDocuments = filterSchema.pick({
  children: true,
  include: true,
  exclude: true,
  purpose: true,
  findings: true,
  searchFiles: true,
})
export type ProjectDocuments = z.infer<typeof projectDocuments>
export const saveSchema = definition.extend({
  confirmation: z.string().optional(),
  id: id.optional(),
  revision: z.string().optional(),
})
const mode = z.enum(['snapshot', 'review', 'live'])
export const selection = z.strictObject({
  ...restrictions,
  ids: z.array(id).min(1).max(200),
  mode,
  recordings: z.boolean(),
})
export const recipient = z.union([
  z.strictObject({ agent: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) }),
  z.strictObject({ name: text.max(100), email: z.email().max(254).toLowerCase() }),
])
export const shareSchema = selection.extend({ revision: text, recipient })
const grantSchema = z.strictObject({
  ...restrictions,
  id,
  invite: z.string().optional(),
  collection: id,
  mode,
  recordings: z.boolean(),
  scope: text,
  approved: paths,
  skipped: paths,
  name: text,
  agent: z.string().optional(),
  email: z.string().optional(),
})
const audit = z.object({
  collection: id,
  name: z.string(),
  at: z.string(),
  action: z.string(),
  titles: z.array(z.string()),
  revisions: z.array(z.string()),
})
const permissions = z.object({
  history: z.array(audit).default([]),
  grants: z.array(grantSchema),
  agents: z.array(z.string()),
})
export type State = { history: Audit[]; collections: Saved[]; grants: Grant[]; agents: string[]; problems: string[] }
export type Setup = {
  base: string
  roots: string[]
  data: string
  store: MarkdownStore | null
  scores?: () => import('../vocabulary/mod.ts').Scores
  scoreFor?: (name: string) => number
  trashDir?: string
}
export function must<T>(
  value: T | null | undefined | false,
  message = 'This collection changed. Refresh the page and try again.',
): T {
  if (!value) throw new CollectionError(message)
  return value
}

// A grant covers the exact definitions reviewed, including descendants. Editing a
// child pauses sharing through its parents until their owners review access again.
const originalRevision = new WeakMap<Saved, string>()
function scopeRevision(raw: string, children: string[]) {
  return children.length ? hash(JSON.stringify([raw, children])) : raw
}

function resolveCollections(rows: Saved[], problems: string[]) {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const visiting = new Set<string>()
  const invalid = new Set<string>()
  function visit(row: Saved): boolean {
    if (originalRevision.has(row)) return true
    if (invalid.has(row.id) || visiting.has(row.id)) return false
    visiting.add(row.id)
    const children = (row.children ?? []).map((id) => byId.get(id))
    const ok = children.every((child) => child && visit(child))
    visiting.delete(row.id)
    if (!ok) {
      invalid.add(row.id)
      problems.push(
        row.name + ' has a missing or circular collection link. Repair the link in its file. Sharing is paused.',
      )
      return false
    }
    originalRevision.set(row, row.revision)
    row.revision = scopeRevision(
      row.revision,
      children.map((c) => c!.revision),
    )
    return true
  }
  return rows.filter(visit)
}

function checkedChildren(rows: Saved[], parent: string | undefined, ids: string[] = []) {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const visited = new Set<string>()
  function check(id: string): Saved {
    must(id !== parent, 'A collection cannot contain itself, even through another collection. Remove that link.')
    const row = must(byId.get(id), 'An included collection is unavailable. Refresh and review the selection.')
    if (!visited.has(id)) {
      visited.add(id)
      row.children?.forEach(check)
    }
    return row
  }
  return ids.map(check)
}

export function hasGrants(state: State, id: string) {
  const shared = new Set(state.grants.map((g) => g.collection))
  for (let n = -1; n !== shared.size;) {
    n = shared.size
    for (const c of state.collections) if (shared.has(c.id)) for (const child of c.children ?? []) shared.add(child)
  }
  return shared.has(id)
}
export function visible(rows: Source[], grant: Grant) {
  const hidden = new Set(grant.withheld)
  rows = rows.filter((s) => !hidden.has(s.item.id))
  if (grant.mode === 'live') return rows
  const approved = new Set(grant.approved)
  return rows.filter((s) => approved.has(s.item.id))
}
export const sameRecipient = (g: Grant, who: Recipient) =>
  'agent' in who ? g.agent === who.agent : g.email === who.email
function permitted(item: Item, grants: (Restrictions & { recordings: boolean })[]): Item {
  const allowed = (name: string) => grants.some((g) => !g.hideFiles?.some(([id, n]) => id === item.id && n === name))
  return {
    ...item,
    transcripts: item.transcripts.filter(allowed),
    files: item.files?.filter((name) =>
      grants.some((g) => g.allowFiles?.some(([id, n]) => id === item.id && n === name)),
    ),
    recordings: item.recordings.filter((name) =>
      grants.some((g) => g.recordings && !g.hideFiles?.some(([id, n]) => id === item.id && n === name)),
    ),
  }
}
function log(state: State, g: Grant, action: string, items: Item[]) {
  state.history.push({
    collection: g.collection,
    name: g.name + (g.email ? ' · ' + g.email : ''),
    at: ZonedDateTime.now('UTC').toString(),
    action,
    titles: items.map((i) => [i.title, ...i.transcripts, ...(i.files ?? []), ...i.recordings].join(' · ')),
    revisions: items.map((i) => i.revision ?? ''),
  })
}
export async function projected(state: State, all: Catalog, filter: (g: Grant) => boolean) {
  const sources = new Map<Source, Grant[]>()
  for (const c of state.collections) {
    const grants = state.grants.filter((g) => filter(g) && g.collection === c.id && g.scope === c.revision)
    if (!grants.length) continue
    const rows = await members(all, c, state.collections)
    for (const g of grants)
      for (const source of visible(rows, g)) {
        const list = sources.get(source) ?? []
        list.push(g)
        sources.set(source, list)
      }
  }
  return [...sources].map(([row, grants]) => {
    const item = permitted(row.item, grants)
    const play = !!item.recordings.length
    const revision = hash(JSON.stringify([row.revision, item.files, item.transcripts, item.recordings]))
    const source: Source = {
      ...row,
      item,
      revision,
      files: row.files.filter((f) => item.transcripts.includes(f.name)),
      originals: row.originals.filter((f) => item.files?.includes(f.name)),
      indexed: undefined,
    }
    return { source, play }
  })
}

export async function impact(
  state: State,
  all: Catalog,
  old: Saved,
  next: Definition | Omit<Definition, 'description'>,
): Promise<Expansion> {
  const grants: Expansion['grants'] = []
  const scope = state.grants.filter((g) => g.collection === old.id && g.scope === old.revision)
  if (!scope.length) return { token: '', grants }
  const before = await members(all, old, state.collections)
  const after = await members(all, next, state.collections)
  const criteria = (d: typeof next) =>
    JSON.stringify([
      d.rules,
      d.purpose,
      d.join,
      !!d.searchFiles,
      checkedChildren(state.collections, old.id, d.children).map((c) => [c.id, c.revision]),
    ])
  for (const g of scope) {
    const seen = new Set(visible(before, g).map((s) => s.item.id))
    const items = visible(after, g)
      .filter((s) => !seen.has(s.item.id))
      .map((s) => permitted(s.item, [g]))
    if (items.length || (g.mode === 'live' && criteria(old) !== criteria(next)))
      grants.push({ id: g.id, name: g.email ? g.name + ' · ' + g.email : g.name, items })
  }
  const token = hash(JSON.stringify([old.revision, scope, criteria(next), next.include, next.exclude, grants]))
  return { grants, token }
}
async function readSelection(state: State, all: Catalog, input: Selection) {
  const selected = [...new Set(input.ids)].map((id) => must(state.collections.find((c) => c.id === id)))
  const rows = await Promise.all(selected.map((c) => members(all, c, state.collections)))
  const revision = hash(
    JSON.stringify([
      input.mode,
      input.recordings,
      input.withheld,
      input.allowFiles,
      input.hideFiles,
      selected.map((c) => [c.id, c.revision]),
      rows.map((group) => group.map((s) => s.revision)),
    ]),
  )
  return { revision, selected, rows }
}
function recipientRevision(state: State, revision: string, who: Recipient) {
  const grants = state.grants.filter((g) => sameRecipient(g, who))
  return hash(JSON.stringify([revision, who, grants]))
}
export async function review(state: State, all: Catalog, input: Selection, who?: Recipient): Promise<Review> {
  const { revision, rows, selected } = await readSelection(state, all, input)
  const hidden = new Set(input.withheld)
  const groups = selected.map((c, i) => ({ name: c.name, count: rows[i].filter((s) => !hidden.has(s.item.id)).length }))
  const available = [...new Set(rows.flat())].map((s) => s.item)
  const items = available.filter((i) => !hidden.has(i.id)).map((i) => permitted(i, [input]))
  const overlap: NonNullable<Review['overlap']> = []
  if (who) {
    const others = state.grants.filter((g) => sameRecipient(g, who) && !input.ids.includes(g.collection))
    const seen = new Map<string, { item: Item; collections: string[] }>()
    for (const grant of others) {
      const name = state.collections.find((c) => c.id === grant.collection)?.name
      if (!name) continue
      const results = await projected(state, all, (g) => g === grant)
      for (const { source } of results) {
        const previous = seen.get(source.item.id)
        if (previous) previous.collections.push(name)
        else seen.set(source.item.id, { item: source.item, collections: [name] })
      }
    }
    for (const { source } of await projected(state, all, (g) => others.includes(g)))
      overlap.push({ item: source.item, collections: seen.get(source.item.id)?.collections ?? [] })
  }
  return { revision: who ? recipientRevision(state, revision, who) : revision, groups, items, available, overlap }
}

export class CollectionStore {
  private readonly definitions: string
  private readonly grantsFile: string
  readonly catalog: ReturnType<typeof createCatalog>
  readonly status = new Map<string, string>()
  private readonly deliveries = new Map<string, string>()
  private deliveryVersion(g: Grant, rows: Source[]) {
    return hash(JSON.stringify([g, visible(rows, g).map((s) => s.revision)]))
  }
  async acknowledge(key: string, initial: State, all: Catalog) {
    for (const g of initial.grants.filter((g) => g.agent === key)) {
      const c = initial.collections.find((c) => g.collection === c.id && c.revision === g.scope)
      if (c) this.deliveries.set(g.id, this.deliveryVersion(g, await members(all, c, initial.collections)))
    }
  }
  constructor(readonly options: Setup) {
    this.definitions = path.join(options.base, 'collections')
    this.grantsFile = path.join(options.data, 'state', 'collections', hash(path.resolve(options.base)), 'access.json')
    this.catalog = createCatalog(options.store, options.base, options.roots, options.data, options.scoreFor)
  }
  async read(): Promise<State> {
    const access = permissions.parse((await readJson(this.grantsFile)) ?? { grants: [], agents: [] })
    const problems: string[] = []
    const collections: Saved[] = []
    const dir = this.definitions
    try {
      must((await lstat(dir)).isDirectory(), 'Collections must be a regular notebook folder.')
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue
        try {
          const raw = await readFile(path.join(dir, entry.name), 'utf8')
          const doc = Document.fromMarkdown(raw)
          const value = stored.parse({ ...doc.yaml, description: doc.markdown.trim() })
          for (const rule of value.rules) if (rule[0] === 'query') await prepareQuery(rule[2])
          collections.push({ ...value, id: id.parse(entry.name.slice(0, -3)), revision: hash(raw) })
        } catch {
          problems.push(
            'Could not read ' +
              entry.name +
              '. Check its collection fields and reload. Sharing from this file is paused.',
          )
        }
      }
    } catch (err) {
      if (!missing(err)) throw err
    }
    return {
      ...access,
      collections: resolveCollections(collections, problems).sort((a, b) => a.name.localeCompare(b.name)),
      problems,
    }
  }
  async overview() {
    const state = await this.read()
    if (!state.collections.length) return { collections: [] as Summary[], problems: state.problems }
    const all = await this.catalog()
    const collections: Summary[] = await Promise.all(
      state.collections.map(async (c) => {
        const rows = await members(all, c, state.collections)
        const access: Access[] = state.grants
          .filter((g) => g.collection === c.id)
          .map((g) => {
            const { scope, approved, skipped, ...rest } = g
            const paused = scope !== c.revision
            const known = new Set([...approved, ...skipped, ...(g.withheld ?? [])])
            const granted = new Set(approved)
            return {
              ...rest,
              paused,
              count: paused ? 0 : visible(rows, g).length,
              inactive: g.mode === 'live' ? [] : rows.filter((s) => !granted.has(s.item.id)).map((s) => s.item.id),
              pending:
                !paused && g.mode === 'review'
                  ? rows.filter((s) => !known.has(s.item.id)).map((s) => permitted(s.item, [g]))
                  : [],
              status: g.agent
                ? this.status.get(g.agent) === 'Synced'
                  ? this.deliveries.get(g.id) === this.deliveryVersion(g, rows)
                    ? 'Latest approved version synced'
                    : 'Update pending'
                  : this.status.get(g.agent)
                : undefined,
            }
          })
        return { ...c, count: rows.length, access }
      }),
    )
    return { collections, problems: state.problems }
  }
  private writeAccess(state: State) {
    return writeJson(this.grantsFile, { grants: state.grants, agents: state.agents, history: state.history })
  }
  private lock<T>(action: (state: State) => Promise<T>) {
    return withProcessLock(this.grantsFile + '.lock', async () => action(await this.read()))
  }
  async ensureProject(project: string, title: string, documents?: ProjectDocuments, reference?: string) {
    return this.save(
      {
        name: title.replace(/\s+/g, ' ').trim().slice(0, 90) || 'Project documents',
        rules: reference ? [['project', reference]] : [],
        join: 'all',
        description: '',
        include: [],
        exclude: [],
        ...documents,
      },
      project,
    )
  }
  async save(input: z.infer<typeof saveSchema>, project?: string, privateOnly = false) {
    return this.lock(async (state) => {
      const { id, revision, description, confirmation, ...config } = saveSchema.parse(input)
      if (project) {
        const existing = state.collections.find((c) => c.projectId === project)
        if (existing) return { id: existing.id }
        const name = config.name
        for (let n = 2; state.collections.some((c) => c.name.toLowerCase() === config.name.toLowerCase()); n++) {
          const suffix = ' (' + n + ')'
          config.name = name.slice(0, 90 - suffix.length) + suffix
        }
      }
      const old = id ? must(state.collections.find((c) => c.id === id && c.revision === revision)) : undefined
      if (privateOnly) must(old && !hasGrants(state, old.id), 'Review access before changing a shared collection.')
      const projectId = old?.projectId ?? project
      const children = checkedChildren(state.collections, id, config.children)
      must(
        projectId || config.purpose || config.rules.length || config.include.length || children.length,
        'Choose a filter, document or collection.',
      )
      must(
        !state.collections.some((c) => c.id !== id && c.name.toLowerCase() === config.name.toLowerCase()),
        'A collection with this name already exists. Choose a different name.',
      )
      const all =
        old ||
        config.rules.some(([key]) => key === 'query') ||
        config.include.length ||
        config.exclude.length ||
        config.findings?.length
          ? await this.catalog(!!id)
          : undefined
      for (const rule of config.rules) if (rule[0] === 'query') await all!.query(rule[2])
      const known = new Set([
        ...(all?.sources ?? []).map((s) => s.item.id),
        ...(old?.include ?? []),
        ...(old?.exclude ?? []),
      ])
      must(
        [...config.include, ...config.exclude].every((v) => known.has(v)),
        'A selected document is no longer available. Review the list and try again.',
      )
      if (config.findings?.length) {
        const current = new Map(all!.sources.map((s) => [s.item.id, s.revision]))
        config.findings = config.findings.filter(
          (row) => config.purpose && current.get(row.id) === row.revision && !config.exclude.includes(row.id),
        )
      }
      const raw = new Document(projectId ? { ...config, projectId } : config, description).toMarkdown()
      if (old) {
        const expansion = await impact(state, all!, old, config)
        must(
          !expansion.grants.length || expansion.token === confirmation,
          'This edit expands access. Review the affected recipients and documents before saving.',
        )
        const file = path.join(this.definitions, old.id + '.md')
        const temp = file + '.' + randomUUID() + '.tmp'
        try {
          await writeFile(temp, raw, { flag: 'wx', mode: 0o600 })
          must(hash(await readFile(file)) === originalRevision.get(old))
          await rename(temp, file)
        } finally {
          await unlink(temp).catch((err) => {
            if (!missing(err)) throw err
          })
        }
        const grants = state.grants.filter((g) => g.collection === id && g.scope === old.revision)
        for (const grant of grants) {
          grant.scope = scopeRevision(
            hash(raw),
            children.map((c) => c.revision),
          )
          const added = expansion.grants.find((g) => g.id === grant.id)
          if (added) log(state, grant, 'Updated sharing rules', added.items)
        }
        if (grants.length) await this.writeAccess(state)
        return { id: old.id }
      }
      await mkdir(this.definitions, { recursive: true })
      const stem =
        imageCreationStamp() + '_' + (slugify(config.name, { preserveCase: true }).slice(0, 95) || 'Collection')
      const taken = new Set((await readdir(this.definitions)).map((f) => f.toLowerCase()))
      for (let n = 1; ; n++) {
        const key = stem + (n === 1 ? '' : '-' + n)
        if (taken.has(key.toLowerCase() + '.md')) continue
        try {
          await writeFile(path.join(this.definitions, key + '.md'), raw, { flag: 'wx', mode: 0o600 })
          return { id: key }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      }
    })
  }
  async remove(id: string, revision: string) {
    await this.lock(async (state) => {
      const row = must(state.collections.find((c) => c.id === id && c.revision === revision))
      must(!row.projectId, 'This collection belongs to a project. Edit its documents from the project.')
      const parent = state.collections.find((c) => c.children?.includes(id))
      must(!parent, 'Remove this collection from “' + parent?.name + '” before deleting it.')
      for (const g of state.grants) if (g.collection === row.id) log(state, g, 'Collection removed', [])
      state.grants = state.grants.filter((g) => g.collection !== row.id)
      await this.writeAccess(state)
      await trashFile(
        path.join(this.definitions, row.id + '.md'),
        this.options.trashDir ?? defaultTrashDir(this.options.data),
      )
    })
  }
  async share(input: Selection & { revision: string }, who: Recipient, name: string) {
    return this.lock(async (state) => {
      const { selected, rows, revision } = await readSelection(state, await this.catalog(true), input)
      must(
        revision === input.revision || recipientRevision(state, revision, who) === input.revision,
        'The shared list changed. Review the current documents before sharing.',
      )
      const ids: string[] = []
      const invite =
        'email' in who
          ? (state.grants.find((g) => g.email === who.email)?.invite ?? randomBytes(24).toString('hex'))
          : undefined
      for (const [i, c] of selected.entries()) {
        const prior = state.grants.find(
          (g) => g.collection === c.id && ('agent' in who ? g.agent === who.agent : g.email === who.email),
        )
        // A public invitation address must not reveal the name of the notebook file.
        const id = prior?.id ?? randomBytes(24).toString('hex')
        // A review of existing permissions must not resolve still-pending additions as a side effect.
        const known = new Set([...(prior?.approved ?? []), ...(prior?.skipped ?? []), ...(prior?.withheld ?? [])])
        const hidden = new Set(input.withheld)
        const pending = new Set(
          prior?.mode === 'review' && input.mode === 'review'
            ? rows[i].filter((s) => hidden.has(s.item.id) && !known.has(s.item.id)).map((s) => s.item.id)
            : [],
        )
        const grant: Grant = {
          id,
          invite,
          collection: c.id,
          name,
          ...who,
          scope: c.revision,
          withheld: input.withheld?.filter((id) => !pending.has(id)),
          hideFiles: input.hideFiles,
          allowFiles: input.allowFiles,
          approved: rows[i].map((s) => s.item.id).filter((id) => !pending.has(id)),
          skipped: [],
          mode: input.mode,
          recordings: input.recordings,
        }
        if (prior) Object.assign(prior, grant)
        else state.grants.push(grant)
        log(
          state,
          grant,
          prior ? 'Updated access' : 'Shared',
          visible(rows[i], grant).map((s) => permitted(s.item, [grant])),
        )
        if (grant.agent) this.status.set(grant.agent, 'Waiting for sync')
        ids.push(id)
      }
      if ('agent' in who && !state.agents.includes(who.agent)) state.agents.push(who.agent)
      await this.writeAccess(state)
      return { ids }
    })
  }
  async access(input: {
    id: string
    action: 'revoke' | 'allow' | 'skip' | 'change'
    document?: string
    documents?: { id: string; revision: string }[]
    mode?: Grant['mode']
    recordings?: boolean
  }) {
    return this.lock(async (state) => {
      const g = must(
        state.grants.find((g) => g.id === input.id),
        'This share has already been removed.',
      )
      if (g.agent) this.status.set(g.agent, 'Waiting for sync')
      if (input.action === 'revoke') {
        this.deliveries.delete(g.id)
        log(state, g, 'Revoked', [])
      }
      if (input.action === 'revoke') state.grants = state.grants.filter((grant) => g !== grant)
      else {
        const c = must(
          state.collections.find((c) => c.id === g.collection && c.revision === g.scope),
          'This collection changed outside Sky. Review and share it again.',
        )
        const rows = await members(await this.catalog(true), c, state.collections)
        if (input.action === 'change') {
          if (input.mode && input.mode !== g.mode) {
            g.approved = visible(rows, g).map((s) => s.item.id)
            g.mode = input.mode
          }
          if (input.recordings !== undefined) g.recordings = input.recordings
          log(
            state,
            g,
            'Changed permissions',
            visible(rows, g).map((s) => permitted(s.item, [g])),
          )
        } else {
          const requested = input.documents ?? [{ id: input.document, revision: undefined }]
          const list = input.action === 'allow' ? g.approved : g.skipped
          const items: Item[] = []
          for (const d of requested) {
            const match = must(
              rows.find((s) => s.item.id === d.id && (!d.revision || s.revision === d.revision)),
              'A document changed. Reopen the pending additions and check the current version.',
            )
            must(
              g.mode === 'review' &&
                !g.skipped.includes(match.item.id) &&
                !g.approved.includes(match.item.id) &&
                !g.withheld?.includes(match.item.id),
              'This addition has already been reviewed.',
            )
            list.push(match.item.id)
            items.push(permitted(match.item, [g]))
          }
          log(state, g, input.action === 'allow' ? 'Approved' : 'Kept private', items)
        }
      }
      await this.writeAccess(state)
    })
  }
  async delivered(key: string, rows: Source[], initial: State) {
    if (!rows.length) return
    await this.lock(async (state) => {
      const grants = state.grants.filter((g) => g.agent === key)
      const current = await this.catalog()
      for (const g of grants) {
        const old = initial.grants.find((a) => a.id === g.id)
        const col = state.collections.find((c) => c.id === g.collection && c.revision === g.scope)
        if (!col || JSON.stringify(old) !== JSON.stringify(g)) continue
        const allowed = new Set(visible(await members(current, col, state.collections), g).map((s) => s.item.id))
        const sent = rows.filter((s) => allowed.has(s.item.id)).map((s) => permitted(s.item, [g]))
        if (sent.length) log(state, g, 'Delivered to agent', sent)
      }
      await this.writeAccess(state)
    })
  }
  async retired(key: string) {
    await this.lock(async (state) => {
      if (state.grants.some((g) => g.agent === key)) return
      state.agents = state.agents.filter((agent) => agent !== key)
      await this.writeAccess(state)
    })
  }
  // Grants use the reusable folder key. Retire them before releasing the name,
  // including any pending sync for an agent that was offline during revocation.
  async removeAgent(key: string, move: () => Promise<void>) {
    await this.lock(async (state) => {
      const grants = state.grants.filter((g) => g.agent !== key)
      const agents = state.agents.filter((agent) => agent !== key)
      const changed = grants.length !== state.grants.length || agents.length !== state.agents.length
      if (changed) await this.writeAccess({ ...state, grants, agents })
      try {
        await move()
      } catch (error) {
        if (changed) await this.writeAccess(state)
        throw error
      }
      this.status.delete(key)
    })
  }
}
