import { existsSync } from 'node:fs'
import * as path from 'node:path'
import * as config from '#config'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import GoalDocument from '#shared/models/Goal/mod.ts'
import { groupDirectory } from '#shared/models/Group/mod.ts'
import { groupKey } from '#shared/models/Group/names.ts'
import IdeaDocument from '#shared/models/Idea/mod.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import OrganizationDocument from '#shared/models/Organization/mod.ts'
import PersonDocument from '#shared/models/Person/mod.ts'
import PlaceDocument from '#shared/models/Place/mod.ts'
import ProjectDocument from '#shared/models/Project/mod.ts'
import DecisionStore from '#shared/models/Store/DecisionStore/mod.ts'
import DocumentStore from '#shared/models/Store/DocumentStore/mod.ts'
import GoalStore from '#shared/models/Store/GoalStore/mod.ts'
import IdeaStore from '#shared/models/Store/IdeaStore/mod.ts'
import OrgStore from '#shared/models/Store/OrgStore/mod.ts'
import PeopleStore from '#shared/models/Store/PeopleStore/mod.ts'
import PlaceStore from '#shared/models/Store/PlaceStore/mod.ts'
import ProjectStore from '#shared/models/Store/ProjectStore/mod.ts'
import StreakStore from '#shared/models/Store/StreakStore/mod.ts'
import TrackingStore from '#shared/models/Store/TrackingStore/mod.ts'
import StreakDocument from '#shared/models/Streak/mod.ts'
import TrackingDocument from '#shared/models/Tracking/mod.ts'

export type EntityType =
  | 'person'
  | 'org'
  | 'group'
  | 'project'
  | 'decision'
  | 'goal'
  | 'streak'
  | 'tracking'
  | 'idea'
  | 'place'
  | 'url'
  | 'document'

export type ResolvedRef =
  | { type: 'person'; value: PersonDocument; path: string; raw: string }
  | { type: 'group'; value: Document; path: string; raw: string }
  | { type: 'org'; value: OrganizationDocument; path: string; raw: string }
  | { type: 'project'; value: ProjectDocument; path: string; raw: string }
  | { type: 'decision'; value: DecisionDocument; path: string; raw: string }
  | { type: 'goal'; value: GoalDocument; path: string; raw: string }
  | { type: 'streak'; value: StreakDocument; path: string; raw: string }
  | { type: 'tracking'; value: TrackingDocument; path: string; raw: string }
  | { type: 'idea'; value: IdeaDocument; path: string; raw: string }
  | { type: 'place'; value: PlaceDocument; path: string; raw: string }
  | { type: 'document'; value: Document; path: string; raw: string }
  | { type: 'file'; value: null; path: string; raw: string }
  | { type: 'url'; value: URL; raw: string }
  | { type: 'unresolved'; value: null; raw: string }

export type ResolveContext = {
  year?: number
  month?: number
  /** Absolute path of the source file (for resolving ./ relative refs) */
  sourceFilePath?: string
}

const URL_PATTERN = /^https?:\/\//i

export interface MarkdownStoreConfig {
  /** Mounted notebooks may only follow references to indexed documents. */
  scope?: config.NotebookScope
  peopleDirs: string[]
  orgDirs: string[]
  projectsDir?: string
  decisionsDir?: string
  goalsDir?: string
  streaksDir?: string
  trackingDir?: string
  ideasDir?: string
  placesDir?: string
  groupsDir?: string
  libraryDir?: string
  /** The AI-owned ai/ dir (ai/memory/ and future ai/ spaces) */
  aiDir?: string
  timeDirs?: string[]
  /**
   * Every other notebook folder (journal/, field-guides/, one made tomorrow). No
   * model fits them, but Sky reads its whole notebook, so they load as plain
   * documents.
   */
  otherDirs?: string[]
}

/** Inside dir by whole path segments, so ideas/ never claims a sibling like ideas-archive/. */
function isInside(filePath: string, dir: string): boolean {
  return filePath.startsWith(dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`)
}

/** Derive all sub-stores from one notebook, including its custom folders. */
function storeConfig(roots: config.NotebookRoots, markdownDirs = roots.DIRS_MARKDOWN): MarkdownStoreConfig {
  const dirs: MarkdownStoreConfig = {
    scope: roots.scope,
    peopleDirs: [roots.DIR_PEOPLE, roots.DIR_PEOPLE_OLD],
    orgDirs: [roots.DIR_ORGS],
    projectsDir: roots.DIR_PROJECTS,
    decisionsDir: roots.DIR_DECISIONS,
    goalsDir: roots.DIR_GOALS,
    streaksDir: roots.DIR_STREAKS,
    trackingDir: roots.DIR_TRACKING,
    ideasDir: roots.DIR_IDEAS,
    placesDir: roots.DIR_PLACES,
    groupsDir: roots.DIR_GROUPS,
    libraryDir: roots.DIR_LIBRARY,
    aiDir: roots.DIR_AI,
    timeDirs: [roots.DIR_TIME],
  }
  const claimed = new Set<string | undefined>([
    ...dirs.peopleDirs,
    ...dirs.orgDirs,
    ...(dirs.timeDirs ?? []),
    dirs.projectsDir,
    dirs.decisionsDir,
    dirs.goalsDir,
    dirs.streaksDir,
    dirs.trackingDir,
    dirs.ideasDir,
    dirs.placesDir,
    dirs.groupsDir,
    dirs.libraryDir,
    dirs.aiDir,
  ])
  return { ...dirs, otherDirs: markdownDirs.filter((dir) => !claimed.has(dir)) }
}

/** Unified store for markdown documents with entity resolution */
export default class MarkdownStore {
  readonly people: PeopleStore
  readonly orgs: OrgStore
  readonly projects: ProjectStore
  readonly decisions: DecisionStore
  readonly goals: GoalStore
  readonly streaks: StreakStore
  readonly tracking: TrackingStore
  readonly ideas: IdeaStore
  readonly places: PlaceStore
  readonly time: DocumentStore
  readonly groups: DocumentStore
  readonly library: DocumentStore
  readonly ai: DocumentStore
  /** Notebook folders no typed store models, read as plain documents */
  readonly other: DocumentStore

  /** Stored config for routing set/delete to correct sub-store */
  private dirs: MarkdownStoreConfig

  private constructor(
    people: PeopleStore,
    orgs: OrgStore,
    projects: ProjectStore,
    decisions: DecisionStore,
    goals: GoalStore,
    streaks: StreakStore,
    tracking: TrackingStore,
    ideas: IdeaStore,
    places: PlaceStore,
    time: DocumentStore,
    groups: DocumentStore,
    library: DocumentStore,
    ai: DocumentStore,
    other: DocumentStore,
    dirs: MarkdownStoreConfig,
  ) {
    this.people = people
    this.orgs = orgs
    this.projects = projects
    this.decisions = decisions
    this.goals = goals
    this.streaks = streaks
    this.tracking = tracking
    this.ideas = ideas
    this.places = places
    this.time = time
    this.groups = groups
    this.library = library
    this.ai = ai
    this.other = other
    this.dirs = dirs
  }

  static async build(cfg: MarkdownStoreConfig): Promise<MarkdownStore> {
    const [
      people,
      orgs,
      projects,
      decisions,
      goals,
      streaks,
      tracking,
      ideas,
      places,
      time,
      groups,
      library,
      ai,
      other,
    ] = await Promise.all([
      PeopleStore.build(cfg.peopleDirs),
      OrgStore.build(cfg.orgDirs),
      cfg.projectsDir ? ProjectStore.build(cfg.projectsDir) : Promise.resolve(ProjectStore.empty()),
      cfg.decisionsDir ? DecisionStore.build(cfg.decisionsDir) : Promise.resolve(DecisionStore.empty()),
      cfg.goalsDir ? GoalStore.build(cfg.goalsDir) : Promise.resolve(GoalStore.empty()),
      cfg.streaksDir ? StreakStore.build(cfg.streaksDir) : Promise.resolve(StreakStore.empty()),
      cfg.trackingDir ? TrackingStore.build(cfg.trackingDir) : Promise.resolve(TrackingStore.empty()),
      cfg.ideasDir ? IdeaStore.build(cfg.ideasDir) : Promise.resolve(IdeaStore.empty()),
      cfg.placesDir ? PlaceStore.build(cfg.placesDir) : Promise.resolve(PlaceStore.empty()),
      DocumentStore.build(cfg.timeDirs ?? []),
      DocumentStore.build(cfg.groupsDir ? [cfg.groupsDir] : []),
      DocumentStore.build(cfg.libraryDir ? [cfg.libraryDir] : []),
      DocumentStore.build(cfg.aiDir ? [cfg.aiDir] : []),
      DocumentStore.build(cfg.otherDirs ?? []),
    ])

    return new MarkdownStore(
      people,
      orgs,
      projects,
      decisions,
      goals,
      streaks,
      tracking,
      ideas,
      places,
      time,
      groups,
      library,
      ai,
      other,
      cfg,
    )
  }

  /**
   * Build a MarkdownStore with all entity directories from config.
   * Loads people, orgs, groups, projects, decisions, goals, ideas, places, time,
   * the library, and every other notebook folder as plain documents.
   */
  static async buildFromAll(roots = config.notebookRoots()): Promise<MarkdownStore> {
    if (roots.scope === 'owner') {
      const { createOwnerNotebook } = await import('#lib/agents/ownerNotebook.ts')
      return (await createOwnerNotebook(roots).snapshot()).store
    }
    return MarkdownStore.build(storeConfig(roots))
  }

  /** Start with the same path routing, but let the owner source supply the exact set of readable files. */
  static async emptyFor(roots: config.NotebookRoots, markdownDirs: string[]): Promise<MarkdownStore> {
    const dirs = storeConfig(roots, markdownDirs)
    return new MarkdownStore(
      await PeopleStore.build([]),
      await OrgStore.build([]),
      ProjectStore.empty(),
      DecisionStore.empty(),
      GoalStore.empty(),
      StreakStore.empty(),
      TrackingStore.empty(),
      IdeaStore.empty(),
      PlaceStore.empty(roots.DIR_PLACES),
      DocumentStore.empty([roots.DIR_TIME]),
      DocumentStore.empty(),
      DocumentStore.empty(),
      DocumentStore.empty(),
      DocumentStore.empty(),
      dirs,
    )
  }

  /**
   * Monotonic mutation counter, bumped by every routed set()/delete().
   *
   * The DomainCollection the query layers serve is a derived copy of this
   * store; this counter is how their caches answer "has the store changed
   * since I built my copy?" — each cache remembers the version it was built
   * at and compares on read (see liveDc() in service/graphql/schema.ts and
   * the executeQuery cache in DomainCollection/query/execute.ts).
   *
   * Invalidation is deliberately pull-based. The push alternative (writers
   * call an explicit reset) already failed once: the watcher reset a module
   * cache the served yoga resolvers never used, so deleted files kept
   * resolving until restart. Bumping inside the only two write paths makes
   * invalidation a side effect of mutation — impossible to forget at a call
   * site. It is a counter rather than a dirty flag because several caches
   * read it independently; a flag would be cleared by whichever cache
   * rebuilt first, leaving the others stale.
   */
  private _version = 0

  get groupsDir(): string | undefined {
    return this.dirs.groupsDir
  }

  get scope(): config.NotebookScope {
    return this.dirs.scope ?? 'self'
  }

  get version(): number {
    return this._version
  }

  /** Sub-store responsible for a file path, or null when no configured directory contains it. */
  private routeFor(
    filePath: string,
  ): { set(filePath: string, contents: string): void; delete(filePath: string): void } | null {
    for (const dir of this.dirs.peopleDirs) {
      if (isInside(filePath, dir)) return this.people
    }
    for (const dir of this.dirs.orgDirs) {
      if (isInside(filePath, dir)) return this.orgs
    }
    if (this.dirs.projectsDir && isInside(filePath, this.dirs.projectsDir)) return this.projects
    if (this.dirs.decisionsDir && isInside(filePath, this.dirs.decisionsDir)) return this.decisions
    if (this.dirs.goalsDir && isInside(filePath, this.dirs.goalsDir)) return this.goals
    if (this.dirs.streaksDir && isInside(filePath, this.dirs.streaksDir)) return this.streaks
    if (this.dirs.trackingDir && isInside(filePath, this.dirs.trackingDir)) return this.tracking
    if (this.dirs.ideasDir && isInside(filePath, this.dirs.ideasDir)) return this.ideas
    if (this.dirs.placesDir && isInside(filePath, this.dirs.placesDir)) return this.places
    if (this.dirs.groupsDir && isInside(filePath, this.dirs.groupsDir)) return this.groups
    if (this.dirs.libraryDir && isInside(filePath, this.dirs.libraryDir)) return this.library
    if (this.dirs.aiDir && isInside(filePath, this.dirs.aiDir)) return this.ai
    for (const dir of this.dirs.timeDirs ?? []) {
      if (isInside(filePath, dir)) return this.time
    }
    for (const dir of this.dirs.otherDirs ?? []) {
      if (isInside(filePath, dir)) return this.other
    }
    return null
  }

  /**
   * Add or update a document by file path and raw contents.
   * Routes to the correct sub-store based on which configured directory the path falls under.
   */
  set(filePath: string, contents: string): void {
    const target = this.routeFor(filePath)
    if (!target) return
    target.set(filePath, contents)
    this._version++
  }

  /**
   * Remove a document by file path.
   * Routes to the correct sub-store based on which configured directory the path falls under.
   */
  delete(filePath: string): void {
    const target = this.routeFor(filePath)
    if (!target) return
    target.delete(filePath)
    this._version++
  }

  /**
   * Resolution order: URL, projects/, decisions/, goals/, streaks/, tracking/, ideas/, places/, groups/, library/, person, org, time doc, unresolved
   */
  resolve(raw: string, context?: ResolveContext): ResolvedRef {
    // Guard against null/undefined/non-string values
    if (typeof raw !== 'string' || !raw) {
      return { type: 'unresolved', value: null, raw: String(raw ?? '') }
    }

    // Relative file reference: ./filename or ./path/to/file
    if (raw.startsWith('./') && context?.sourceFilePath) {
      const dir = path.dirname(context.sourceFilePath)
      const resolved = path.resolve(dir, raw)
      // Try exact path first, then with .md extension
      const candidates = [resolved, `${resolved}.md`]
      for (const candidate of candidates) {
        if (this.scope === 'owner' ? this.findByPath(candidate) : existsSync(candidate)) {
          return { type: 'file', value: null, path: candidate, raw }
        }
      }
    }

    if (URL_PATTERN.test(raw)) {
      try {
        return { type: 'url', value: new URL(raw), raw }
      } catch {
        // Invalid URL, continue
      }
    }

    if (raw.startsWith('projects/')) {
      const projectName = raw.slice('projects/'.length)
      const project = this.projects.find(projectName)
      if (project) {
        return { type: 'project', value: project.value, path: project.path, raw }
      }
    }

    if (raw.startsWith('decisions/')) {
      const decisionName = raw.slice('decisions/'.length)
      const decision = this.decisions.find(decisionName)
      if (decision) {
        return { type: 'decision', value: decision.value, path: decision.path, raw }
      }
    }

    if (raw.startsWith('goals/')) {
      const goalName = raw.slice('goals/'.length)
      const goal = this.goals.find(goalName)
      if (goal) {
        return { type: 'goal', value: goal.value, path: goal.path, raw }
      }
    }

    if (raw.startsWith('streaks/')) {
      const streakName = raw.slice('streaks/'.length)
      const streak = this.streaks.find(streakName)
      if (streak) {
        return { type: 'streak', value: streak.value, path: streak.path, raw }
      }
    }

    if (raw.startsWith('tracking/')) {
      const trackingName = raw.slice('tracking/'.length)
      const tracking = this.tracking.find(trackingName)
      if (tracking) {
        return { type: 'tracking', value: tracking.value, path: tracking.path, raw }
      }
    }

    if (raw.startsWith('ideas/')) {
      const ideaName = raw.slice('ideas/'.length)
      const idea = this.ideas.find(ideaName)
      if (idea) {
        return { type: 'idea', value: idea.value, path: idea.path, raw }
      }
    }

    if (/^places\//i.test(raw.trim())) {
      const place = this.places.findByPlacePath(raw)
      if (place) {
        return { type: 'place', value: place.value, path: place.path, raw }
      }
      return { type: 'unresolved', value: null, raw }
    }

    if (raw.startsWith('groups/') && this.dirs.groupsDir) {
      const name = raw.slice('groups/'.length)
      const group = groupDirectory(this).get(groupKey(name))
      if (group?.file) return { type: 'group', value: group.file.doc, path: group.file.path, raw }
      // A membership-only or ambiguous name must never fall through to another group's filename.
      if (group) return { type: 'unresolved', value: null, raw }
      for (const candidate of [name, `${name}.md`]) {
        const file = path.join(this.dirs.groupsDir, candidate)
        const doc = this.groups.findByPath(file)
        if (doc) return { type: 'group', value: doc, path: file, raw }
      }
      return { type: 'unresolved', value: null, raw }
    }

    if (raw.startsWith('library/') && this.dirs.libraryDir) {
      const subpath = raw.slice('library/'.length)
      for (const candidate of [
        path.join(this.dirs.libraryDir, `${subpath}.md`),
        path.join(this.dirs.libraryDir, subpath),
      ]) {
        const doc = this.library.findByPath(candidate)
        if (doc) {
          return { type: 'document', value: doc, path: candidate, raw }
        }
      }
    }

    if (/^(?:people|people-old)\//i.test(raw)) {
      const normalized = raw.replace(/^\/+/, '')
      for (const dir of this.dirs.peopleDirs) {
        const dirName = path.basename(dir).toLowerCase()
        if (!normalized.toLowerCase().startsWith(`${dirName}/`)) continue
        const subpath = normalized.slice(dirName.length + 1)
        for (const candidate of [path.join(dir, `${subpath}.md`), path.join(dir, subpath)]) {
          const doc = this.people.findByPath(candidate)
          if (doc) return { type: 'person', value: doc, path: candidate, raw }
        }
      }
    }

    if (/^orgs\//i.test(raw)) {
      const subpath = raw.slice('orgs/'.length)
      for (const dir of this.dirs.orgDirs) {
        for (const candidate of [path.join(dir, `${subpath}.md`), path.join(dir, subpath)]) {
          const doc = this.orgs.findByPath(candidate)
          if (doc) return { type: 'org', value: doc, path: candidate, raw }
        }
      }
    }

    const person = this.people.find(raw)
    if (person) {
      return { type: 'person', value: person.value, path: person.path, raw }
    }

    const org = this.orgs.find(raw)
    if (org) {
      return { type: 'org', value: org.value, path: org.path, raw }
    }

    // Older UI selections saved a place's name. Retain unambiguous spellings.
    const place = this.places.find(raw)
    if (place) return { type: 'place', value: place.value, path: place.path, raw }

    const doc = this.time.resolveRef(raw, context ?? {})
    if (doc) {
      return { type: 'document', value: doc.value, path: doc.path, raw }
    }

    return { type: 'unresolved', value: null, raw }
  }

  resolveAll(rawStrings: Iterable<string>, context?: ResolveContext): ResolvedRef[] {
    return Array.from(rawStrings).map((raw) => this.resolve(raw, context))
  }

  canResolve(raw: string, context?: ResolveContext): boolean {
    return this.resolve(raw, context).type !== 'unresolved'
  }

  /**
   * Look up a document by its absolute file path across all sub-stores.
   */
  findByPath(filePath: string): { doc: Document; type: EntityType } | undefined {
    const person = this.people.findByPath(filePath)
    if (person) return { doc: person, type: 'person' }

    const org = this.orgs.findByPath(filePath)
    if (org) return { doc: org, type: 'org' }

    const project = this.projects.findByPath(filePath)
    if (project) return { doc: project, type: 'project' }

    const decision = this.decisions.findByPath(filePath)
    if (decision) return { doc: decision, type: 'decision' }

    const goal = this.goals.findByPath(filePath)
    if (goal) return { doc: goal, type: 'goal' }

    const streak = this.streaks.findByPath(filePath)
    if (streak) return { doc: streak, type: 'streak' }

    const tracking = this.tracking.findByPath(filePath)
    if (tracking) return { doc: tracking, type: 'tracking' }

    const idea = this.ideas.findByPath(filePath)
    if (idea) return { doc: idea, type: 'idea' }

    const place = this.places.findByPath(filePath)
    if (place) return { doc: place, type: 'place' }

    const timeDoc = this.time.findByPath(filePath)
    if (timeDoc) return { doc: timeDoc, type: 'document' }

    const group = this.groups.findByPath(filePath)
    if (group) return { doc: group, type: 'group' }

    const libraryDoc = this.library.findByPath(filePath)
    if (libraryDoc) return { doc: libraryDoc, type: 'document' }

    const aiDoc = this.ai.findByPath(filePath)
    if (aiDoc) return { doc: aiDoc, type: 'document' }

    const otherDoc = this.other.findByPath(filePath)
    if (otherDoc) return { doc: otherDoc, type: 'document' }

    return undefined
  }
}
