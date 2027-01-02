/**
 * The research subagent's tool set: three read-only notebook tools over
 * the running service. No creation, no approvals, and no discovery of
 * other chat tools — the set is closed, so a research run can never
 * recurse or write.
 *
 * Document text comes from the service's page endpoint, never from the
 * files: the service strips the machine comments (a saved chat's context
 * log is most of its bytes) and defines the offsets, so research reads the
 * same characters the chat does. The person lookup lists filenames locally
 * and pages their text through the same endpoint.
 *
 * The sub-model is its own repair loop: an invalid query comes back as
 * the validator's errors in the tool result, and the model fixes and
 * retries within its step budget — there is no nested repair model call.
 * ContextAssembler ranks query results; bounded document pages enforce
 * their serialized size before they reach the sub-model. The query layer
 * deliberately never caps a date-bounded match set; the embedder owns the budget.
 */

import * as path from 'node:path'
import { jsonSchema } from 'ai'
import type CommandService from '#commands/lib/core/CommandService.ts'
import { createOwnerNotebook } from '#lib/agents/ownerNotebook.ts'
import { DIR_PEOPLE, DIR_PEOPLE_OLD, type NotebookScope } from '#shared/config.ts'
import { parseNotebookScope } from '#shared/config/notebookRoots.ts'
import { exists, walkToArray } from '#shared/fs/mod.ts'
import ContextAssembler from '#shared/models/AI/ContextAssembler/mod.ts'
import { type DocumentPageFetcher, fetchDocumentPages } from '#shared/models/AI/DocumentPages/client.ts'
import { type DocumentPage, isDocumentPage } from '#shared/models/AI/DocumentPages/mod.ts'
import {
  createChatScorer,
  type DocProvenance,
  extractTopicTerms,
  tierForResultSize,
} from '#shared/models/Chat/ChatContext/score.ts'
import DomainCollection from '#shared/models/DomainCollection/mod.ts'
import {
  expandMissingSubfields,
  graphQLValidationErrors,
  normalizeGraphQLQuery,
} from '#shared/models/DomainCollection/query/normalize.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { type OwnerNotebook, OwnerUnavailable } from '#shared/models/Markdown/Store/owner.ts'
import truncate from '#shared/strings/truncate.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { fitDocumentPages } from './documents.ts'
import { digestCrowdedMeetings } from './meetingDigest.ts'
import { queryRoots, scopeQuery } from './sources.ts'

/** Budget for one query result's embedded markdown. */
const QUERY_RESULT_MAX_TOKENS = 30_000
/** Documents read per query before budgeting — the assembler prunes further. */
const QUERY_READ_CAP = 120
/** Person files returned per lookup. */
const PERSON_MATCH_CAP = 3

/** Paths the run actually surfaced to the sub-model — the report's source list. */
export interface ResearchTrace {
  sources: Set<string>
}

export interface ResearchToolsOptions {
  tasks: CommandService
  baseDir: string
  today: PlainDate
  trace: ResearchTrace
  contextTokens: number
  /** The research question — its words rank a capped result the way the chat ranks its context. */
  question?: string
  /** The GraphQL root fields notebook_query may read (one part of a research run); absent, every root. */
  roots?: readonly string[]
  /** The root fields the run's other parts search; absent, every other root. A run of some parts leaves roots unsearched. */
  elsewhere?: readonly string[]
  /** Injected store for an isolated notebook; production builds it lazily. */
  loadStore?: () => Promise<MarkdownStore>
  /** Pages of document text; production asks the running service. */
  fetchPages?: DocumentPageFetcher
  owner?: { notebook: OwnerNotebook; fetchPages: DocumentPageFetcher }
}

/** Lowercased, separator-free form both sides of a person match reduce to. */
function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Person-file candidates for a name, best first: an exact stem match
 * outranks a stem containing every token of the name. Pure — exported for
 * tests.
 */
export function matchPersonFiles(files: string[], name: string): string[] {
  const wanted = normalizeForMatch(name)
  if (!wanted) return []
  const tokens = wanted.split(' ')
  const exact: string[] = []
  const partial: string[] = []
  for (const file of files) {
    const stem = normalizeForMatch(path.basename(file, '.md'))
    if (stem === wanted) exact.push(file)
    else if (tokens.every((t) => stem.includes(t))) partial.push(file)
  }
  return [...exact, ...partial]
}

/**
 * Normalize and validate a model-written query. Returns the query ready to
 * execute, or the validator's errors for the model to repair. Exported for
 * tests.
 */
export async function prepareQuery(graphql: string): Promise<{ query: string; errors: string[] | null }> {
  const query = await expandMissingSubfields(normalizeGraphQLQuery(graphql))
  const errors = await graphQLValidationErrors(query)
  return { query, errors: errors ?? null }
}

export function createResearchTools(opts: ResearchToolsOptions) {
  const { tasks, today, trace, contextTokens, question, roots, elsewhere } = opts
  const selfPages = opts.fetchPages ?? ((requests) => fetchDocumentPages(requests, 'ai:research'))
  const maxChars = Math.floor(Math.min(QUERY_RESULT_MAX_TOKENS, contextTokens) * 4)
  const closed = { success: false, error: 'The parent chat has disabled notebook reading.' }

  // One store per run, built lazily on the first query that returns
  // documents — lookups and reads never pay for it.
  let storePromise: Promise<MarkdownStore> | null = null
  const getSelfStore = () => (storePromise ??= (opts.loadStore ?? (() => MarkdownStore.buildFromAll()))())

  const owner = opts.owner?.notebook ?? createOwnerNotebook()
  const ownerPages: DocumentPageFetcher =
    opts.owner?.fetchPages ?? ((requests) => fetchDocumentPages(requests, 'ai:research', 'owner'))
  // Qualify citations so even a follow-up read with only the returned path cannot land on self.
  const selected = (scope: NotebookScope) =>
    scope === 'owner'
      ? {
          baseDir: owner.baseDir,
          fetchPages: ownerPages,
          getStore: async () => (await owner.snapshot()).store,
          cite: (page: DocumentPage) => ({ ...page, path: `owner:${page.path}` }),
        }
      : { baseDir: opts.baseDir, fetchPages: selfPages, getStore: getSelfStore, cite: (page: DocumentPage) => page }
  const scopeField = {
    type: 'string',
    enum: ['self', 'owner'],
    description:
      'Self (default) is your own notebook. Owner is the read-only notebook shared by your human owner. Look up their identity in owner:me/about.md.',
  } as const
  const invalidScope = { success: false, error: 'Choose a single notebook scope, self or owner.' }

  return {
    notebook_query: {
      description:
        'Run a GraphQL query against the notebook. Returns matching documents as markdown, plus match/return counts. If the result reports validation errors, fix the query and retry. If matched exceeds returned, the result was capped — tighten the date bounds or the filters instead of concluding absence.',
      inputSchema: jsonSchema<{ graphql: string; scope?: NotebookScope }>({
        type: 'object',
        properties: {
          scope: scopeField,
          graphql: { type: 'string', description: 'The GraphQL query, following the schema in your instructions' },
        },
        required: ['graphql'],
      }),
      execute: async ({ graphql, scope: requestedScope }: { graphql: string; scope?: NotebookScope }) => {
        if (contextTokens <= 0) return closed
        const notebook = parseNotebookScope(requestedScope)
        if (!notebook) return invalidScope
        const { baseDir, fetchPages, getStore, cite } = selected(notebook)
        const { query, errors } = await prepareQuery(graphql)
        if (errors) return { valid: false, errors }
        // Other agents search the other roots. A stray top-level field is dropped and named so the rest still
        // runs; a query left with nothing, or reaching outside through fragments, is refused as a validation
        // error, which the model repairs.
        const scoped = roots ? scopeQuery(query, roots) : undefined
        const runnable = scoped ? scoped.query : query
        const dropped = scoped?.dropped ?? []
        const outside = roots ? (runnable ? queryRoots(runnable).filter((root) => !roots.includes(root)) : dropped) : []
        if (roots && (!runnable || outside.length > 0)) {
          const named = `${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'}`
          return {
            valid: false,
            errors: [`${named} outside your part of the notebook. Query only these root fields: ${roots.join(', ')}.`],
          }
        }
        const it = dropped.length === 1 ? 'it' : 'them'
        // In a run of some parts, a dropped root may be one nobody searches: saying so keeps it out of the report.
        const searched = dropped.every((root) => !elsewhere || elsewhere.includes(root))
        const scopeNotice =
          roots && dropped.length
            ? {
                scope: `Left out ${dropped.join(', ')}: ${searched ? `another part of the research searches ${it}` : `this run does not search ${it}`}. Your root fields: ${roots.join(', ')}.`,
              }
            : {}

        const result = await tasks.run('markdown:sel', {
          graphql: runnable,
          raw: true,
          server: 'true',
          ...(notebook === 'owner' ? { scope: notebook } : {}),
        })
        if (result.status !== 'success') {
          return { success: false, error: truncate(result.message ?? 'Query execution failed', 500) }
        }
        const paths: string[] = result.data?.paths ?? []
        const truncations = (result.data?.truncations ?? []).map(
          (t: { field: string; matched: number; returned: number }) => ({
            field: t.field,
            matched: t.matched,
            returned: t.returned,
          }),
        )
        if (paths.length === 0) {
          return {
            matched: 0,
            markdown: '',
            note: 'No documents matched. Consider different vocabulary, a wider date window, or another root field.',
            ...scopeNotice,
          }
        }

        // The first page of each document, from the service: it is the text
        // the sub-model may read, so it is also the text that gets scored.
        const docs: Array<{ doc: Document; path: string }> = []
        const pageByPath = new Map<string, DocumentPage>()
        const firstPages = await fetchPages(paths.slice(0, QUERY_READ_CAP).map((p) => ({ path: p })))
        // Meetings that do not all fit come back as digests, so one query covers a whole period of them.
        const readable = await digestCrowdedMeetings(firstPages.filter(isDocumentPage), maxChars, fetchPages)
        for (const page of readable) {
          const abs = path.resolve(baseDir, page.path)
          try {
            pageByPath.set(abs, page)
            docs.push({ doc: Document.fromMarkdown(page.markdown), path: abs })
          } catch {
            // Skip a page that does not parse as a document
          }
        }
        let store: MarkdownStore
        try {
          store = await getStore()
        } catch (err) {
          if (err instanceof OwnerUnavailable) return { success: false, error: err.message }
          throw err
        }
        const collection = DomainCollection.fromDocuments(docs, store, { depth: 1 })
        // A capped result keeps what matches the question, not what is newest:
        // the chat's scorer, with the query's own selectivity as provenance.
        const provenance = new Map<string, DocProvenance>(
          docs.map((d) => [d.path, { tier: tierForResultSize(paths.length), hits: 1, lastHitTurn: 1 }]),
        )
        const { scorer } = createChatScorer({
          today,
          collection,
          terms: extractTopicTerms(question, [query]),
          provenance,
          turn: 1,
        })
        const assembler = ContextAssembler.from(collection, {
          scorer,
          maxTokens: Math.min(QUERY_RESULT_MAX_TOKENS, contextTokens),
        })
        const metadata = {
          matched: paths.length,
          rendered: 0,
          truncated: truncations.length > 0 ? truncations : undefined,
        }
        // ContextAssembler's budget is deliberately soft: one oversized doc is
        // still admitted. Cap the actual payload here, with recoverable pages.
        // Linked documents the store added are paged through the service too.
        const linked = assembler.kept.map(({ item }) => item.path).filter((p) => !pageByPath.has(p))
        for (const page of linked.length > 0 ? await fetchPages(linked.map((p) => ({ path: p }))) : []) {
          if (isDocumentPage(page)) pageByPath.set(path.resolve(baseDir, page.path), page)
        }
        const pages: DocumentPage[] = []
        for (const { item } of assembler.kept) {
          const page = pageByPath.get(item.path)
          if (page) pages.push(cite(page))
        }
        const documents = fitDocumentPages(pages, maxChars - JSON.stringify(metadata).length - 32)
        for (const doc of documents) trace.sources.add(doc.path)
        return { ...metadata, rendered: documents.length, documents, ...scopeNotice }
      },
    },

    notebook_read: {
      description:
        'Read a page of a notebook document by its path. Continue at nextOffset to read more, or use find to jump to literal text in a long document. Offsets count characters from the start of the document as research reads it.',
      inputSchema: jsonSchema<{ scope?: NotebookScope; path: string; offset?: number; find?: string }>({
        type: 'object',
        properties: {
          scope: scopeField,
          path: {
            type: 'string',
            description: 'A returned owner: path or notebook-relative document path, e.g. "projects/atlas.md"',
          },
          offset: {
            type: 'integer',
            minimum: 0,
            description: 'Start here, or search for find from here; defaults to 0',
          },
          find: { type: 'string', description: 'Optional literal text to locate, ignoring case' },
        },
        required: ['path'],
      }),
      execute: async ({
        path: requested,
        scope,
        offset = 0,
        find,
      }: {
        path: string
        scope?: NotebookScope
        offset?: number
        find?: string
      }) => {
        if (contextTokens <= 0) return closed
        const qualified = requested.startsWith('owner:')
        const notebook = parseNotebookScope(qualified && scope === undefined ? 'owner' : scope)
        if (!notebook || (qualified && notebook !== 'owner')) return invalidScope
        const { baseDir, fetchPages, cite } = selected(notebook)
        const abs = path.resolve(baseDir, qualified ? requested.slice('owner:'.length) : requested)
        if (!abs.startsWith(baseDir + path.sep)) return { success: false, error: 'Path is outside the notebook.' }
        const [result] = await fetchPages([{ path: abs, offset, ...(find ? { find } : {}) }])
        if (!result || 'error' in result)
          return { success: false, error: result?.error ?? `No document at ${requested}.` }
        if (!isDocumentPage(result)) return { path: requested, found: false, note: result.note }
        const [page] = fitDocumentPages([cite(result)], maxChars - 2)
        if (!page) return { success: false, error: 'The reading budget is too small for this document excerpt.' }
        trace.sources.add(page.path)
        return page
      },
    },

    person_lookup: {
      description:
        'Find a person\'s profile document by name (exact or partial, e.g. "Jane" or "Jane Doe"). Returns the best-matching person files. For their recent activity, follow up with notebook_query using involves or from/to filters.',
      inputSchema: jsonSchema<{ name: string; scope?: NotebookScope }>({
        type: 'object',
        properties: {
          scope: scopeField,
          name: { type: 'string', description: "The person's name as referenced" },
        },
        required: ['name'],
      }),
      execute: async ({ name, scope }: { name: string; scope?: NotebookScope }) => {
        if (contextTokens <= 0) return closed
        const notebook = parseNotebookScope(scope)
        if (!notebook) return invalidScope
        const { fetchPages, cite } = selected(notebook)
        let files: string[]
        if (notebook === 'owner') {
          try {
            files = (await owner.snapshot()).store.people
              .getAll()
              .toArray()
              .map((item) => item.path)
          } catch (err) {
            if (err instanceof OwnerUnavailable) return { success: false, error: err.message }
            throw err
          }
        } else {
          const roots: string[] = []
          for (const root of [DIR_PEOPLE, DIR_PEOPLE_OLD]) {
            if (await exists(root)) roots.push(root)
          }
          const entries = roots.length > 0 ? await walkToArray(roots) : []
          files = entries.map((e) => e.path).filter((p) => p.endsWith('.md'))
        }
        const matched = matchPersonFiles(files, name).slice(0, PERSON_MATCH_CAP)
        if (matched.length === 0) {
          return {
            matches: [],
            note: `No person file matched "${name}". Try notebook_query with involves/from/to filters or bodyContains.`,
          }
        }
        const pages = (await fetchPages(matched.map((file) => ({ path: file })))).filter(isDocumentPage)
        const matches = fitDocumentPages(pages.map(cite), maxChars - 16)
        for (const match of matches) trace.sources.add(match.path)
        return { matches }
      },
    },
  }
}
