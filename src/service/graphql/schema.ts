/**
 * Shared GraphQL schema and yoga instance factory.
 *
 * Uses the DomainCollection master schema (schema.graphql) as the base,
 * with legacy extensions for VSCode autocomplete and subscriptions.
 *
 * Used by both run.ts (production) and server.ts (testing).
 */

import * as path from 'node:path'
import { createSchema, createYoga, type YogaServerInstance } from 'graphql-yoga'
import { readTextFileSync } from '#shared/fs/mod.ts'
import { createDomainResolvers } from '#shared/models/DomainCollection/query/resolvers/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import type { OwnerSnapshot } from '#shared/models/Markdown/Store/owner.ts'
import { recipientPriorities } from '#shared/models/Person/priorities.ts'
import {
  MarkdownSaveConflictError,
  readMarkdownContent,
  saveMarkdownContent,
} from '../handler/markdown-preview/content.ts'
import { isPathWithinRoots, resolveMarkdownPreviewRequest } from '../handler/markdown-preview/request.ts'
import { createScoreLookup } from '../scoring/contacts.ts'
import type { Store } from '../store.ts'
import * as resolvers from './resolvers/mod.ts'

/**
 * The directory scope for the document read/write resolvers — the same
 * base + allowlist the docs editor's REST content API is gated by, so the
 * two write paths can never disagree about what is editable. `path` values
 * are relative to baseDir. Owner reads also accept an absolute result from
 * a DomainCollection query after normalizing it against the mounted root.
 */
export interface DocumentRoots {
  baseDir: string
  dirs: string[]
}

/**
 * Context passed to resolvers.
 */
export interface GraphQLContext {
  store: Store
  markdownStore: MarkdownStore | null
}

// Load DomainCollection master schema
const dcSchemaPath = new URL('../../_shared-ts/models/DomainCollection/query/schema.graphql', import.meta.url).pathname
const dcSchema = readTextFileSync(dcSchemaPath)

// Owner requests get only these queries. Write operations, subscriptions and the
// service's machine-local autocomplete and activity indexes are exclusive to self.
const readTypeDefs = `
${dcSchema}

extend type Query {
  # Convenience single-item lookups
  person(name: String!): Person
  recipientPriorities(recipient: String!): String
  org(name: String!): Org
  project(name: String!): Project

  # Convenience list-all queries
  allPeople: [Person!]!
  allOrgs: [Org!]!
  allProjects: [Project!]!

  # Ref resolution (for DocumentLinkProvider Cmd+Click)
  resolveRefs(refs: [String!]!, year: Int, month: Int, sourceFilePath: String): [ResolvedRef!]!

  # Raw document read with the version handle saveDocument's conflict check needs.
  # Null when no file exists at the path; errors on paths outside the notebook scope.
  documentContent(path: String!): DocumentContent
}

# version is an unsigned 32-bit content hash — Float because GraphQL Int is signed 32-bit.
type DocumentContent {
  path: String!
  content: String!
  version: Float!
}

type ResolvedRef {
  ref: String!
  path: String
  type: String!
}

`

export const typeDefs = `
${readTypeDefs}

type PersonWithScore {
  name: String!
  score: Float!
  familiarityScore: Float!
  lastInteraction: String
}

type OrgWithScore {
  name: String!
  score: Float!
  lastInteraction: String
}

type TagWithScore {
  name: String!
  score: Float!
  lastSeen: String
  fileCount: Int!
}

extend type Query {
  # Legacy queries (VSCode autocomplete — return string arrays)
  peopleNames: [String!]!
  projectNames: [String!]!
  tags: [String!]!
  organizations: [String!]!
  peopleWithScores: [PersonWithScore!]!
  organizationsWithScores: [OrgWithScore!]!
  tagsWithScores: [TagWithScore!]!
}

type SaveDocumentResult {
  saved: Boolean!
  conflict: Boolean!
  # On save: the new snapshot. On conflict: the current disk snapshot, so the
  # caller can re-apply its edit and retry with the fresh version.
  document: DocumentContent!
  message: String
}

type Mutation {
  # Whole-document write with optimistic concurrency: pass the version from
  # documentContent and the save is refused (conflict: true) if the file
  # changed meanwhile. Edits existing documents only — creation stays with
  # the capture flows that own each document type's shape.
  saveDocument(path: String!, content: String!, version: Float, force: Boolean): SaveDocumentResult!
}

type Subscription {
  tagsUpdated: [String!]!
  peopleUpdated: [String!]!
  organizationsUpdated: [String!]!
  peopleWithScoresUpdated: [PersonWithScore!]!
  organizationsWithScoresUpdated: [OrgWithScore!]!
  tagsWithScoresUpdated: [TagWithScore!]!
}
`

function resolveDocPath(docRoots: DocumentRoots | null, fileParam: string) {
  if (!docRoots) throw new Error('Document API unavailable: no markdown roots configured')
  const resolved = resolveMarkdownPreviewRequest(fileParam, undefined, docRoots.baseDir, docRoots.dirs)
  if (!resolved.ok) throw new Error(resolved.message)
  return resolved.value
}

function notebookQueries(
  source:
    | OwnerSnapshot
    | {
        store: MarkdownStore | null
        roots: DocumentRoots | null
        scoreFor: (name: string) => number
      },
) {
  const markdownStore = source.store
  const owner = 'files' in source ? source : undefined
  const docRoots = 'roots' in source ? source.roots : source
  const scoreFor = 'scoreFor' in source ? source.scoreFor : undefined
  // DomainCollection resolvers wrap a snapshot (a derived copy) of the
  // MarkdownStore. dcVersion records which store version the copy was built
  // from; liveDc() compares it to the live version on every read and rebuilds
  // on mismatch. Without that check, yoga served the boot-time scan for the
  // whole process lifetime — deleted files kept resolving, new files stayed
  // invisible until the next restart.
  //
  // Lazy compare-on-read beats the alternatives here:
  //  - an explicit reset call from the watcher is what silently failed
  //    before (it cleared executeQuery's cache, never this closure);
  //  - rebuilding eagerly on every file event wastes work — saves and sync
  //    touches fire constantly with no query in between;
  //  - rebuilding on every query pays fromStore() (~55ms on the production
  //    store) even when nothing changed, versus two integer reads.
  let dc: ReturnType<typeof createDomainResolvers> | null = null
  let dcVersion = -1
  const liveDc = () => {
    if (!markdownStore) return null
    if (!dc || dcVersion !== markdownStore.version) {
      dc = createDomainResolvers(markdownStore, { scoreFor })
      dcVersion = markdownStore.version
    }
    return dc
  }

  // DomainCollection query delegation (DC resolvers take (args, gqlCtx, info);
  // createSchema passes (parent, args, ctx, info) — ctx/info forwarded so the
  // resolvers can report capped results into the request context, which the
  // truncation plugin then surfaces as response extensions. `satisfies` keeps
  // this map exhaustive over createDomainResolvers: a query added there
  // without a delegate here is a compile error. A missing delegate resolves
  // null, violates the non-null schema types ([Chat!]! etc.), and kills every
  // query touching the field.
  const dcDelegates = {
    meetings: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.meetings(args, ctx, info) ?? [],
    messages: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.messages(args, ctx, info) ?? [],
    videos: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.videos(args, ctx, info) ?? [],
    recaps: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.recaps(args, ctx, info) ?? [],
    people: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.people(args, ctx, info) ?? [],
    groups: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.groups(args, ctx, info) ?? [],
    orgs: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.orgs(args, ctx, info) ?? [],
    projects: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.projects(args, ctx, info) ?? [],
    decisions: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.decisions(args, ctx, info) ?? [],
    goals: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.goals(args, ctx, info) ?? [],
    streaks: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.streaks(args, ctx, info) ?? [],
    tracking: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.tracking(args, ctx, info) ?? [],
    places: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.places(args, ctx, info) ?? [],
    ideas: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.ideas(args, ctx, info) ?? [],
    days: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.days(args, ctx, info) ?? [],
    dailySummaries: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.dailySummaries(args, ctx, info) ?? [],
    journals: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.journals(args, ctx, info) ?? [],
    chats: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.chats(args, ctx, info) ?? [],
    notes: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.notes(args, ctx, info) ?? [],
    documents: (_: unknown, args: any, ctx: any, info: any) => liveDc()?.documents(args, ctx, info) ?? [],
  } satisfies Record<keyof ReturnType<typeof createDomainResolvers>, unknown>

  return {
    // DomainCollection queries — exhaustiveness enforced on dcDelegates above
    ...dcDelegates,

    // Convenience single-item lookups
    person: (_: unknown, { name }: { name: string }) => {
      const results = liveDc()?.people({ where: { name } }) ?? []
      return results[0] ?? null
    },
    recipientPriorities: (_: unknown, { recipient }: { recipient: string }) =>
      markdownStore ? recipientPriorities(recipient, markdownStore.people.getAll()) : null,
    org: (_: unknown, { name }: { name: string }) => {
      const results = liveDc()?.orgs({ where: { name } }) ?? []
      return results[0] ?? null
    },
    project: (_: unknown, { name }: { name: string }) => {
      const results = liveDc()?.projects({ where: { name } }) ?? []
      return results[0] ?? null
    },

    // Convenience list-all queries. "All" means all: these serve as
    // indexes (the CLI's people index for profile subject discovery), so
    // the runaway cap that guards a bare `people {}` query must not apply
    // — it silently kept the first 500 profiles of a larger notebook and
    // hid the rest from every consumer, with no truncation reported.
    allPeople: () => liveDc()?.people({ limit: Infinity }) ?? [],
    allOrgs: () => liveDc()?.orgs({ limit: Infinity }) ?? [],
    allProjects: () => liveDc()?.projects({ limit: Infinity }) ?? [],

    // Ref resolution
    resolveRefs: (_: unknown, args: { refs: string[]; year?: number; month?: number; sourceFilePath?: string }) => {
      if (!markdownStore) return []
      const sourceFilePath =
        docRoots && args.sourceFilePath ? path.resolve(docRoots.baseDir, args.sourceFilePath) : args.sourceFilePath
      const context = {
        ...(args.year != null ? { year: args.year, month: args.month } : {}),
        ...(sourceFilePath ? { sourceFilePath } : {}),
      }
      return args.refs.map((ref) => {
        if (
          docRoots &&
          sourceFilePath &&
          ref.startsWith('./') &&
          (!isPathWithinRoots(sourceFilePath, docRoots.dirs) ||
            !isPathWithinRoots(path.resolve(path.dirname(sourceFilePath), ref), docRoots.dirs))
        ) {
          return { ref, type: 'unresolved', path: null }
        }
        const resolved = markdownStore.resolve(ref, context)
        return {
          ref: resolved.raw,
          path: 'path' in resolved ? resolved.path : null,
          type: resolved.type,
        }
      })
    },

    // Raw document read — same gate and version semantics as the REST
    // content API, so a version read here is valid currency for either
    // write path. Null on a missing file; scope violations throw.
    documentContent: async (_: unknown, { path: fileParam }: { path: string }) => {
      const { filePath, relativePath } = resolveDocPath(
        docRoots,
        owner && path.isAbsolute(fileParam) ? path.relative(owner.baseDir, fileParam) : fileParam,
      )
      try {
        const snapshot = await readMarkdownContent(filePath, owner)
        return { path: relativePath, content: snapshot.content, version: snapshot.version }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
        throw err
      }
    },
  }
}

/**
 * Create GraphQL resolvers bound to store instances.
 */
export function createResolvers(
  store: Store,
  markdownStore: MarkdownStore | null,
  docRoots: DocumentRoots | null = null,
) {
  return {
    Query: {
      // Legacy resolvers (string arrays for VSCode autocomplete)
      peopleNames: () => Array.from(store.people).toSorted(),
      projectNames: resolvers.projects,
      tags: () => Array.from(store.tags).toSorted(),
      organizations: () => Array.from(store.organizations).toSorted(),
      peopleWithScores: () => store.getPeopleWithScores(),
      organizationsWithScores: () => store.getOrganizationsWithScores(),
      tagsWithScores: () => store.getTagsWithScores(),

      ...notebookQueries({ store: markdownStore, roots: docRoots, scoreFor: createScoreLookup(store) }),
    },

    Mutation: {
      // Whole-document save behind the docs editor's conflict check. A
      // version mismatch is a normal outcome, not an error: the caller gets
      // the current disk snapshot back to re-apply against and retry.
      saveDocument: async (
        _: unknown,
        args: { path: string; content: string; version?: number | null; force?: boolean | null },
      ) => {
        const { filePath, relativePath } = resolveDocPath(docRoots, args.path)
        try {
          const snapshot = await saveMarkdownContent(
            filePath,
            args.content,
            args.version ?? undefined,
            args.force === true,
          )
          return {
            saved: true,
            conflict: false,
            document: { path: relativePath, content: snapshot.content, version: snapshot.version },
          }
        } catch (err) {
          if (err instanceof MarkdownSaveConflictError) {
            return {
              saved: false,
              conflict: true,
              document: { path: relativePath, content: err.currentContent, version: err.currentVersion },
              message: err.message,
            }
          }
          // Edits only, by design — a missing file means the caller should be
          // in a capture flow (person:new, org:new), not writing blind.
          if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            throw new Error(`Document not found: ${relativePath}`)
          }
          throw err
        }
      },
    },

    Subscription: {
      tagsUpdated: {
        subscribe: async function* () {
          while (true) {
            const tags = await new Promise((resolve) => {
              store.once('tagsUpdated', resolve)
            })
            yield { tagsUpdated: Array.from(tags as Iterable<string>).toSorted() }
          }
        },
      },
      peopleUpdated: {
        subscribe: async function* () {
          while (true) {
            const people = await new Promise((resolve) => {
              store.once('peopleUpdated', resolve)
            })
            yield { peopleUpdated: Array.from(people as Iterable<string>).toSorted() }
          }
        },
      },
      organizationsUpdated: {
        subscribe: async function* () {
          while (true) {
            const orgs = await new Promise((resolve) => {
              store.once('organizationsUpdated', resolve)
            })
            yield { organizationsUpdated: Array.from(orgs as Iterable<string>).toSorted() }
          }
        },
      },
      peopleWithScoresUpdated: {
        subscribe: async function* () {
          while (true) {
            const scores = await new Promise((resolve) => {
              store.once('personScoresUpdated', resolve)
            })
            yield { peopleWithScoresUpdated: scores }
          }
        },
      },
      organizationsWithScoresUpdated: {
        subscribe: async function* () {
          while (true) {
            const scores = await new Promise((resolve) => {
              store.once('orgScoresUpdated', resolve)
            })
            yield { organizationsWithScoresUpdated: scores }
          }
        },
      },
      tagsWithScoresUpdated: {
        subscribe: async function* () {
          while (true) {
            const scores = await new Promise((resolve) => {
              store.once('tagScoresUpdated', resolve)
            })
            yield { tagsWithScoresUpdated: scores }
          }
        },
      },
    },
  }
}

/**
 * Surface resolver-reported truncations as GraphQL response `extensions`.
 *
 * The resolvers push QueryTruncation records into the per-request context
 * (seeded here); a capped result is otherwise indistinguishable from a
 * complete one on the wire. `extensions` is the spec's side-channel for
 * exactly this — no schema change, invisible to consumers that ignore it.
 */
const truncationExtensionsPlugin = {
  onExecute({ args }: { args: { contextValue: Record<string, unknown> } }) {
    const truncations: unknown[] = []
    args.contextValue.truncations = truncations
    return {
      onExecuteDone({ result, setResult }: { result: unknown; setResult: (r: unknown) => void }) {
        if (truncations.length === 0) return
        // Incremental/stream results (subscriptions) have no single extensions object
        if (result && typeof result === 'object' && Symbol.asyncIterator in result) return
        const single = result as { extensions?: Record<string, unknown> }
        setResult({ ...single, extensions: { ...(single.extensions ?? {}), truncations } })
      },
    }
  },
}

/**
 * Create a GraphQL Yoga instance bound to specific stores.
 */
export function createYogaInstance(
  store: Store,
  markdownStore: MarkdownStore | null = null,
  docRoots: DocumentRoots | null = null,
): YogaServerInstance<object, object> {
  return notebookYoga(createSchema({ typeDefs, resolvers: createResolvers(store, markdownStore, docRoots) }))
}

const ownerServers = new WeakMap<OwnerSnapshot, YogaServerInstance<object, object>>()

export function ownerYoga(snapshot: OwnerSnapshot): YogaServerInstance<object, object> {
  let yoga = ownerServers.get(snapshot)
  if (!yoga) {
    yoga = notebookYoga(
      createSchema({
        typeDefs: readTypeDefs,
        resolvers: { Query: notebookQueries(snapshot) },
      }),
    )
    ownerServers.set(snapshot, yoga)
  }
  return yoga
}

function notebookYoga(schema: ReturnType<typeof createSchema>): YogaServerInstance<object, object> {
  return createYoga({
    graphqlEndpoint: '/graphql',
    schema,
    plugins: [truncationExtensionsPlugin],
    // The HTTP app decides which requests arrive (localRequest.ts); GraphQL adds no cross-origin headers.
    cors: false,
    // Localhost single-user service: expose real resolver errors to clients.
    // Yoga's default masking rewrites them to "Unexpected error.", which made
    // ai:chat context failures undiagnosable from the CLI side.
    maskedErrors: false,
  })
}
