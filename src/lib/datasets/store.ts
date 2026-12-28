import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { allocateReadableId } from '#lib/money/format.ts'
import { atomicWrite, hash, readOptional } from '#lib/outbox/files.ts'
import type { TrackingStore } from '#lib/tracking/store.ts'
import { TrackingError } from '#lib/tracking/types.ts'
import { stringify } from '#shared/yaml/mod.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import {
  changeDetails,
  datasetAction,
  full,
  noAccess,
  importInput,
  policyEdit,
  readAction,
  type AgentRef,
  type Catalog,
  type DatasetAction,
  type DatasetInfo,
  type DatasetResult,
  type Grant,
  type HistoryEntry,
  type Mutation,
  type Page,
  type PolicyEdit,
  type Receipt,
  type Rights,
} from './protocol.ts'
import { encode, inferCsv, openCsv, readCsv } from './providers/csv.ts'
import { prepare, safeFile, type Definition, type Roots, type Source, type Undo } from './providers/source.ts'
import { initializeSqlite, openSqlite } from './providers/sqlite.ts'
import { openTracking, trackingDefinition, trackingStore } from './providers/tracking.ts'
import { DatasetError, parseSelect, selectRows, stale } from './query.ts'

type Access = { owner: AgentRef | null; grants: Grant[]; token: string }
type Registry = { definitions: Definition[]; access: Record<string, Access>; creation: AgentRef[] }
type Entry = Omit<HistoryEntry, 'canUndo'>
type Journal = { entries: Entry[]; latest?: { revision: string; undo: Undo } }
type Import = z.infer<typeof importInput>
const same = (a?: AgentRef | null, b?: AgentRef | null) =>
  Boolean(a && b && a.key === b.key && a.registration === b.registration)
const actorKey = (agent?: AgentRef) => (agent ? agent.key + '@' + agent.registration : 'owner')
const digest = (v: unknown) => hash(JSON.stringify(v))
const empty = (): Access => ({ owner: null, grants: [], token: '' })
const unavailable = () => new DatasetError('Dataset unavailable. Check access in Resources or refresh Datasets.', 403)
const accessFor = (access: Access, agent?: AgentRef): Rights =>
  !agent || same(access.owner, agent) ? full : (access.grants.find((g) => same(g.agent, agent))?.rights ?? noAccess)

export class DatasetReview extends Error {
  constructor(
    readonly request: Mutation,
    readonly version: string,
    readonly name: string,
    readonly before?: string,
  ) {
    super('Waiting for dataset approval.')
  }
}
export function datasetMessage(e: unknown) {
  if (e instanceof DatasetError || e instanceof TrackingError) return e.message
  if (e instanceof z.ZodError) return 'Check the dataset fields. ' + e.issues[0].message
  return 'Could not confirm the dataset operation. Refresh the dataset and check its source and history.'
}

function relativeFile(d: Definition) {
  if (d.provider === 'csv') return 'data/' + d.locator
  return (d.storage === 'state' ? 'state/' : '') + 'datasets/' + d.id + '.sqlite'
}
function describe(d: Definition, permission: Access, agent?: AgentRef): DatasetInfo {
  const { name, description, id, storage, provider } = d
  const access = { ...accessFor(permission, agent) }
  if (provider === 'tracking') access.schema = 'off'
  return {
    id,
    name,
    description,
    storage,
    provider,
    access,
    owner: agent && !same(agent, permission.owner) ? null : permission.owner,
    ...(!agent && {
      source: provider === 'tracking' ? 'Tracking · ' + d.locator : relativeFile(d),
      grants: permission.grants,
    }),
  }
}
function definitionText(d: Definition) {
  return (
    '---\n' +
    stringify({ title: d.name, provider: d.provider, source: relativeFile(d), columns: d.columns }).trimEnd() +
    '\n---\n\n' +
    d.description +
    '\n'
  )
}

export class DatasetStore {
  readonly state: string
  readonly tracking: TrackingStore
  constructor(
    readonly roots: Roots,
    tracking?: TrackingStore,
  ) {
    this.state = join(roots.DIR_USER_DATA, 'state', 'datasets')
    this.tracking = tracking ?? trackingStore(roots)
  }
  private locked<T>(fn: (index: Registry) => Promise<T>) {
    return withProcessLock(join(this.state, 'catalog.lock'), async () => {
      const index = (await readJson<Registry>(join(this.state, 'catalog.json'))) ?? {
        definitions: [],
        access: {},
        creation: [],
      }
      return fn(index)
    })
  }
  private save(index: Registry) {
    return writeJson(join(this.state, 'catalog.json'), index, 2, { sync: true })
  }
  private async directory(
    index: Registry,
    agent?: AgentRef,
  ): Promise<{ definitions: Definition[]; warnings: string[] }> {
    const definitions = [...index.definitions],
      warnings: string[] = []
    try {
      const report = await this.tracking.definitions()
      for (const tracker of report.trackers) definitions.push(trackingDefinition(tracker))
      if (report.errors.length && !agent)
        warnings.push('Some trackers could not be loaded. Check Tracking and refresh.')
    } catch {
      if (!agent) warnings.push('Tracking is unavailable. Check its files and refresh.')
    }
    return { definitions, warnings }
  }
  private async resolve(index: Registry, id: string) {
    const d =
      index.definitions.find((d) => d.id === id) ??
      (id.startsWith('tracking-') ? (await this.directory(index)).definitions.find((d) => d.id === id) : undefined)
    if (!d) throw unavailable()
    return d
  }
  private async file(d: Definition, create = false) {
    return safeFile(d.provider === 'csv' ? this.roots.DIR_BASE : this.roots.DIR_USER_DATA, relativeFile(d), create)
  }
  private async open(d: Definition): Promise<Source> {
    if (d.provider === 'tracking') return openTracking(this.tracking, d.locator)
    const path = await this.file(d)
    if (d.provider === 'csv') return openCsv(path, d.columns)
    if (d.provider === 'sqlite') return openSqlite(path, d.columns)
    throw new DatasetError('This dataset needs a provider that is unavailable.')
  }
  private historyFile(id: string) {
    return join(this.state, 'history', id + '.json')
  }
  private async journal(id: string): Promise<Journal> {
    return (await readJson<Journal>(this.historyFile(id))) ?? { entries: [] }
  }
  private async record(id: string, action: string, actor: string, latest?: Journal['latest']) {
    const { entries } = await this.journal(id)
    const entry = { id: randomUUID(), action, actor, at: instantNow() }
    entries.unshift(entry)
    await writeJson(this.historyFile(id), { entries, latest }, undefined, { sync: true })
    return entry.id
  }
  async catalog(agent?: AgentRef): Promise<Catalog> {
    return this.locked(async (index) => {
      const { definitions, warnings } = await this.directory(index, agent)
      const datasets = definitions
        .map((d) => describe(d, index.access[d.id] ?? empty(), agent))
        .filter((d) => d.access.read)
      return {
        datasets,
        warnings,
        version: agent ? digest(datasets) : digest(index),
        creation: index.creation.filter((a) => !agent || same(agent, a)),
      }
    })
  }
  async editAccess(raw: PolicyEdit) {
    const edit = policyEdit.parse(raw)
    return this.locked(async (index) => {
      if (digest(index) !== edit.version)
        throw new DatasetError('Dataset permissions changed. Refresh and review them before saving.', 409)
      if (edit.op === 'creation') {
        index.creation = index.creation.filter((a) => !same(a, edit.agent))
        if (edit.enabled) index.creation.push(edit.agent)
      } else {
        const d = await this.resolve(index, edit.id)
        const current = index.access[d.id] ?? empty()
        current.token = randomUUID()
        current.grants = current.grants.filter((g) => !same(g.agent, edit.agent))
        if (edit.op === 'transfer') {
          if (d.provider === 'tracking' && edit.agent)
            throw new DatasetError('Sky Tracking belongs to the notebook. Grant access to maintain it instead.')
          current.owner = edit.agent
        } else {
          if (same(edit.agent, current.owner))
            throw new DatasetError('Transfer ownership before changing this agent’s access.')
          if (!edit.rights.read && Object.values(edit.rights).some((mode) => mode === 'allow' || mode === 'review'))
            throw new DatasetError('Enable read access before granting changes.')
          if (d.provider === 'tracking' && edit.rights.schema !== 'off')
            throw new DatasetError('Manage the schema in Tracking.')
          if (edit.rights.read) current.grants.push({ agent: edit.agent, rights: edit.rights })
        }
        index.access[d.id] = current
      }
      await this.save(index)
    })
  }
  async read(input: Exclude<z.infer<typeof readAction>, { op: 'list' }>, agent?: AgentRef): Promise<Page> {
    return this.locked(async (index) => {
      const access = Object.hasOwn(index.access, input.id) ? index.access[input.id] : empty()
      if (!accessFor(access, agent).read) throw unavailable()
      const d = await this.resolve(index, input.id)
      const dataset = describe(d, access, agent)
      const source = await this.open(d)
      const { rows, revision, columns, warnings, updated } = source
      if ('revision' in input && input.revision && input.revision !== revision) throw stale()
      const output =
        input.op === 'describe'
          ? { rows: [], matched: rows.length }
          : selectRows(columns, rows, input.op === 'sql' ? parseSelect(input) : input)
      const date = columns.find((c) => c.type === 'date')
      let from: string | undefined, through: string | undefined
      if (date)
        for (const row of rows) {
          const value = row.values[date.name]
          if (typeof value === 'string') {
            if (!from || value < from) from = value
            if (!through || value > through) through = value
          }
        }
      let history: HistoryEntry[] | undefined
      if (!agent) {
        const journal = await this.journal(d.id)
        history = journal.entries
          .slice(0, 50)
          .map((entry, i) => ({ ...entry, canUndo: i === 0 && journal.latest?.revision === revision }))
      }
      return {
        dataset,
        columns,
        revision,
        total: rows.length,
        warnings,
        updated,
        from,
        through,
        ...output,
        ...(history && { history }),
      }
    })
  }
  // Reserve before touching a provider. A lost acknowledgement must never replay a mutation.
  private async once(
    input: { operationId: string },
    agent: AgentRef | undefined,
    perform: (start: () => Promise<void>) => Promise<Receipt>,
  ) {
    const key = digest([actorKey(agent), input.operationId])
    const file = join(this.state, 'operations', key + '.json')
    const fingerprint = digest(input)
    const prior = await readJson<{ fingerprint: string; receipt?: Receipt }>(file)
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw new DatasetError('This operation ID has already been used. Choose a new one.', 409)
      if (prior.receipt) return prior.receipt
      throw new DatasetError(
        'This change is unconfirmed. Check the records and history before making another change.',
        409,
      )
    }
    const receipt = await perform(() => writeJson(file, { fingerprint }, undefined, { sync: true }))
    await writeJson(file, { fingerprint, receipt }, undefined, { sync: true })
    return receipt
  }
  private async create(
    index: Registry,
    input: Extract<DatasetAction, { op: 'create' }> | Import,
    agent?: AgentRef,
    starting?: () => Promise<void>,
  ) {
    if (agent && !index.creation.some((a) => same(a, agent)))
      throw new DatasetError('Dataset creation is disabled for this agent. Enable it in Resources.', 403)
    return this.once(input, agent, async (start) => {
      const docs = join(this.roots.DIR_BASE, 'datasets')
      await mkdir(docs, { recursive: true })
      const existing = (await readdir(docs)).map((f) => f.replace(/\.md$/i, ''))
      const id = allocateReadableId(input.name, [...existing, ...index.definitions.map((d) => d.id)])
      const provider = 'provider' in input ? input.provider : 'csv'
      const storage = 'storage' in input && input.storage === 'state' ? 'state' : 'data'
      if (storage === 'state' && provider !== 'sqlite')
        throw new DatasetError('State storage is available for SQLite databases.')
      const linked = 'file' in input ? input.file : undefined
      if (linked && (!/\.csv$/i.test(linked) || /^tracking\//i.test(linked)))
        throw new DatasetError('Choose a CSV in data. Tracker records appear automatically.')
      const locator = linked ?? (provider === 'csv' ? 'datasets/' + id + '.csv' : 'records')
      if (
        linked &&
        index.definitions.some((d) => d.provider === 'csv' && d.locator.toLowerCase() === linked.toLowerCase())
      )
        throw new DatasetError('That CSV is already connected. Open the existing dataset.', 409)
      const csv = linked
        ? await readCsv(await safeFile(this.roots.DIR_BASE, 'data/' + linked))
        : 'csv' in input
          ? input.csv
          : undefined
      const columns = 'columns' in input ? input.columns : inferCsv(csv ?? '')
      const d: Definition = {
        id,
        name: input.name,
        description: input.description ?? '',
        provider,
        storage,
        locator,
        columns,
      }
      const doc = await safeFile(this.roots.DIR_BASE, 'datasets/' + id + '.md', true)
      const file = await this.file(d, !linked)
      await starting?.()
      await start()
      if (!linked) {
        await writeFile(file, provider === 'csv' ? (csv ?? encode(columns.map((c) => c.name)) + '\n') : '', {
          flag: 'wx',
          mode: 0o600,
        })
        if (provider === 'sqlite') initializeSqlite(file, columns)
      }
      await writeFile(doc, definitionText(d), { flag: 'wx', mode: 0o600 })
      index.definitions.push(d)
      index.access[id] = { owner: agent ?? null, grants: [], token: randomUUID() }
      await this.save(index)
      const changeId = await this.record(id, linked ? 'link' : 'create', agent?.key ?? 'You')
      return { id, changeId, message: 'Created ' + input.name + '.' }
    })
  }
  // The owner can pick a top-level CSV or enter a nested path explicitly. Discovery never opens a file.
  async notebookCsvs() {
    const dir = join(this.roots.DIR_BASE, 'data')
    const info = await lstat(dir).catch((e) => {
      if (!missing(e)) throw e
      return undefined
    })
    if (!info?.isDirectory()) return []
    const files = await readdir(dir, { withFileTypes: true })
    return this.locked(async (index) => {
      const linked = new Set(index.definitions.filter((d) => d.provider === 'csv').map((d) => d.locator.toLowerCase()))
      return files
        .filter(
          (f) => f.isFile() && !f.name.startsWith('.') && /\.csv$/i.test(f.name) && !linked.has(f.name.toLowerCase()),
        )
        .map((f) => f.name)
        .sort()
    })
  }
  async importCsv(raw: Import) {
    const input = importInput.parse(raw)
    return this.locked((index) => this.create(index, input))
  }
  private async schemaFile(d: Definition) {
    const file = await safeFile(this.roots.DIR_BASE, 'datasets/' + d.id + '.md')
    if ((await readOptional(file)) !== definitionText(d))
      throw new DatasetError('The dataset definition changed outside Sky. Review it before editing the schema.', 409)
    return file
  }
  async preview(input: Mutation) {
    return this.locked(async (index) => {
      const d = await this.resolve(index, input.id)
      const change = prepare(await this.open(d), input)
      const before = 'row' in change ? JSON.stringify(change.row.values, null, 2) : undefined
      return [d.name, changeDetails(input, before)]
    })
  }
  async execute(
    raw: DatasetAction,
    agent?: AgentRef,
    approval?: string,
    starting?: () => Promise<void>,
  ): Promise<DatasetResult> {
    const input = datasetAction.parse(raw)
    if (input.op === 'list') return this.catalog(agent)
    if (!('operationId' in input)) return this.read(input, agent)
    return this.locked(async (index) => {
      if (input.op === 'create') return this.create(index, input, agent, starting)
      const access = Object.hasOwn(index.access, input.id) ? index.access[input.id] : empty()
      const rights = accessFor(access, agent)
      const mode = rights[input.op]
      if (!rights.read || mode === 'off') throw unavailable()
      if (approval && (approval !== access.token || mode !== 'review'))
        throw new DatasetError('The dataset grant changed. This approval is no longer valid.', 409)
      const d = await this.resolve(index, input.id)
      return this.once(input, agent, async (start) => {
        const source = await this.open(d)
        const change = prepare(source, input)
        if (change.op === 'schema' && d.provider === 'tracking')
          throw new DatasetError('Use Tracking to edit the schema.')
        const doc = change.op === 'schema' ? await this.schemaFile(d) : undefined
        if (mode === 'review' && !approval)
          throw new DatasetReview(
            input,
            access.token,
            d.name,
            'row' in change ? JSON.stringify(change.row.values, null, 2) : undefined,
          )
        await starting?.()
        await start()
        const latest = await source.apply(change)
        if (change.op === 'schema' && doc) {
          d.columns.push(change.column)
          await atomicWrite(doc, definitionText(d), { sync: true })
          await this.save(index)
        }
        const changeId = await this.record(d.id, input.op, agent?.key ?? 'You', latest)
        return { id: d.id, changeId, message: 'Saved changes to ' + d.name + '.' }
      })
    })
  }
  async undo(id: string, changeId: string) {
    return this.locked(async (index) => {
      const d = await this.resolve(index, id)
      const journal = await this.journal(d.id)
      const entry = journal.entries[0]
      if (!journal.latest || entry?.id !== changeId) throw stale()
      const source = await this.open(d)
      if (source.revision !== journal.latest.revision) throw stale()
      const doc = entry.action === 'schema' ? await this.schemaFile(d) : undefined
      await source.restore(journal.latest.undo)
      if (doc) {
        d.columns.pop()
        await atomicWrite(doc, definitionText(d), { sync: true })
        await this.save(index)
      }
      await this.record(id, 'undo ' + entry.action, 'You')
    })
  }
}
