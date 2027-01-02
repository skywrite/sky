import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'

export type FolderTone = 'blue' | 'mint' | 'violet' | 'orange' | 'green' | 'yellow' | 'quiet'

export type ExplorerIconName =
  | 'archive'
  | 'automations'
  | 'book'
  | 'calendar'
  | 'chart'
  | 'chat'
  | 'chevronRight'
  | 'collapse'
  | 'collections'
  | 'compass'
  | 'copy'
  | 'datasets'
  | 'external'
  | 'file'
  | 'flame'
  | 'folder'
  | 'future'
  | 'grid'
  | 'groups'
  | 'library'
  | 'list'
  | 'orgs'
  | 'people'
  | 'places'
  | 'plus'
  | 'projects'
  | 'search'
  | 'spark'
  | 'trash'
  | 'user'
  | 'wrench'

export interface FolderMeta {
  label: string
  icon: ExplorerIconName
  tone: FolderTone
  description: string
  unit?: [singular: string, plural: string]
}

const KNOWN_FOLDERS: Record<string, FolderMeta> = {
  ai: {
    label: 'AI',
    icon: 'spark',
    tone: 'violet',
    description: 'Prompts, memory notes, and AI context',
  },
  automations: {
    label: 'Automations',
    icon: 'automations',
    tone: 'orange',
    description: 'Scheduled workflows and charters',
    unit: ['charter', 'charters'],
  },
  collections: {
    label: 'Collections',
    icon: 'collections',
    tone: 'blue',
    description: 'Saved filters and grouped views',
  },
  data: {
    label: 'Data',
    icon: 'datasets',
    tone: 'mint',
    description: 'Structured notebook records and references',
  },
  datasets: {
    label: 'Datasets',
    icon: 'datasets',
    tone: 'mint',
    description: 'Tables, CSVs, and connected history',
  },
  decisions: {
    label: 'Decisions',
    icon: 'compass',
    tone: 'blue',
    description: 'Key choices, tradeoffs, and outcomes',
    unit: ['decision', 'decisions'],
  },
  goals: {
    label: 'Goals',
    icon: 'future',
    tone: 'green',
    description: 'Outcomes, horizons, and milestones',
    unit: ['goal', 'goals'],
  },
  groups: {
    label: 'Groups',
    icon: 'groups',
    tone: 'blue',
    description: 'Circles and shared rosters',
    unit: ['group', 'groups'],
  },
  ideas: {
    label: 'Ideas',
    icon: 'spark',
    tone: 'yellow',
    description: 'Rough concepts, sketches, and hypotheses',
  },
  journal: {
    label: 'Journal',
    icon: 'book',
    tone: 'orange',
    description: 'Reflections and long-form writing',
    unit: ['entry', 'entries'],
  },
  library: {
    label: 'Library',
    icon: 'library',
    tone: 'violet',
    description: 'Books, articles, and reference highlights',
  },
  me: {
    label: 'Me',
    icon: 'user',
    tone: 'orange',
    description: 'Bio, principles, and personal context',
  },
  orgs: {
    label: 'Organizations',
    icon: 'orgs',
    tone: 'mint',
    description: 'Companies, teams, and partners',
    unit: ['profile', 'profiles'],
  },
  people: {
    label: 'People',
    icon: 'people',
    tone: 'mint',
    description: 'Contacts, relationship notes, and history',
    unit: ['profile', 'profiles'],
  },
  'people-old': {
    label: 'People Archive',
    icon: 'archive',
    tone: 'quiet',
    description: 'Archived contact records',
  },
  places: {
    label: 'Places',
    icon: 'places',
    tone: 'green',
    description: 'Saved locations, trips, and favorite spots',
    unit: ['place', 'places'],
  },
  projects: {
    label: 'Projects',
    icon: 'projects',
    tone: 'violet',
    description: 'Active briefs, specs, and project notes',
  },
  streaks: {
    label: 'Streaks',
    icon: 'flame',
    tone: 'orange',
    description: 'Recurring daily habit logs',
    unit: ['habit', 'habits'],
  },
  time: {
    label: 'Time',
    icon: 'calendar',
    tone: 'blue',
    description: 'Daily logs, meetings, messages, and weekly plans',
  },
  tools: {
    label: 'Tools',
    icon: 'wrench',
    tone: 'quiet',
    description: 'Helper notes and utilities',
  },
  tracking: {
    label: 'Tracking',
    icon: 'chart',
    tone: 'mint',
    description: 'Personal check-ins and measurements',
    unit: ['metric', 'metrics'],
  },
}

const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to'])

/** Turn an unknown folder slug into readable Title Case (`reading-notes` → `Reading Notes`). */
export function titleCaseSlug(slug: string): string {
  const words = slug.split(/[-_\s]+/).filter(Boolean)
  if (words.length === 0) return slug
  return words
    .map((word, index) => {
      const lower = word.toLowerCase()
      if (index > 0 && index < words.length - 1 && SMALL_WORDS.has(lower)) return lower
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join(' ')
}

/** Semantic display metadata for a top-level notebook folder, with a clean fallback for custom folders. */
export function folderMetaOf(slug: string): FolderMeta {
  const known = KNOWN_FOLDERS[slug.toLowerCase()]
  if (known) return known
  return {
    label: titleCaseSlug(slug),
    icon: 'folder',
    tone: 'quiet',
    description: 'Notebook folder',
  }
}

const COUNT_FORMAT = new Intl.NumberFormat('en-US')

export function formatCount(count: number): string {
  return COUNT_FORMAT.format(count)
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${formatCount(count)} ${count === 1 ? singular : plural}`
}

export function folderCountLabel(slug: string, count: number): string {
  const unit = KNOWN_FOLDERS[slug.toLowerCase()]?.unit
  if (unit) return pluralize(count, unit[0], unit[1])
  return pluralize(count, 'note', 'notes')
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function formatYmdShort(ymd: string, todayYmd: string): string {
  const [y, m, d] = ymd.split('-')
  const month = SHORT_MONTHS[Number(m) - 1]
  if (!month || !d) return ymd
  const day = Number(d)
  return y === todayYmd.slice(0, 4) ? `${month} ${day}` : `${month} ${day}, ${y}`
}

function epochToYmd(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(ms)
  const map = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${map.year}-${map.month}-${map.day}`
}

/**
 * Compact relative or short calendar date (`Just now`, `14m ago`, `2h ago`, `Yesterday`, `Dec 29`).
 * Accepts explicit `nowMs` and `todayYmd` for deterministic unit tests without JS `Date`.
 */
export function formatUpdated(
  updatedAt?: number,
  updatedDate?: string,
  nowMs: number = new ZonedDateTime().epochMilliseconds,
  todayYmd: string = PlainDate.today().ymd,
): string {
  if (typeof updatedAt === 'number' && Number.isFinite(updatedAt)) {
    const diffMs = nowMs - updatedAt
    // `ZonedDateTime` carries minute precision, so a file saved within the current minute can be up to 60s ahead.
    if (diffMs > -120_000 && diffMs < 60_000) return 'Just now'
    if (diffMs >= 60_000 && diffMs < 24 * 60 * 60 * 1000) {
      const mins = Math.floor(diffMs / 60_000)
      if (mins < 60) return `${mins}m ago`
      const hours = Math.floor(mins / 60)
      return `${hours}h ago`
    }
    const ymd = epochToYmd(updatedAt)
    const today = new PlainDate(todayYmd)
    if (ymd === todayYmd) return 'Today'
    if (ymd === today.addDays(-1).ymd) return 'Yesterday'
    return formatYmdShort(ymd, todayYmd)
  }

  if (updatedDate && /^\d{4}-\d{2}-\d{2}$/.test(updatedDate)) {
    const today = new PlainDate(todayYmd)
    if (updatedDate === todayYmd) return 'Today'
    if (updatedDate === today.addDays(-1).ymd) return 'Yesterday'
    return formatYmdShort(updatedDate, todayYmd)
  }

  return ''
}

/** Numeric sort key combining file mtime and YYYY-MM-DD fallback so sorting is consistent. */
export function recencyKey(updatedAt?: number, updatedDate?: string): number {
  if (typeof updatedAt === 'number' && Number.isFinite(updatedAt)) return updatedAt
  if (updatedDate && /^\d{4}-\d{2}-\d{2}$/.test(updatedDate)) {
    const [y, m, d] = updatedDate.split('-').map(Number)
    return ((y ?? 0) * 10000 + (m ?? 0) * 100 + (d ?? 0)) * 1000
  }
  return 0
}
