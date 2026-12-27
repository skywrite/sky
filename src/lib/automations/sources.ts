import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import * as path from 'node:path'
import type { AutomationCapabilityGap } from './setupTypes.ts'

export const AI_TASK_COMMAND = 'automations:ai-task'

/**
 * Strictly bounded tool allowlist for scheduled AI judgment tasks.
 * External publishing, posting, and messaging tools are intentionally absent —
 * private drafting and external publication are separate authorization decisions.
 */
export const ALLOWED_AI_TASK_TOOLS = ['read-sources', 'write-private-draft'] as const
export type AiTaskTool = (typeof ALLOWED_AI_TASK_TOOLS)[number]
export const DEFAULT_AI_TASK_TOOLS: readonly AiTaskTool[] = ['read-sources', 'write-private-draft']

export const DEFAULT_MAX_DURATION_SEC = 120
export const MAX_DURATION_SEC_LIMIT = 600
export const DEFAULT_MAX_COST_USD = 0.5
export const MAX_COST_USD_LIMIT = 10
export const DEFAULT_MAX_STEPS = 6
export const MAX_STEPS_LIMIT = 15

const MAX_FILES_PER_SOURCE = 20
const MAX_CHARS_PER_DOCUMENT = 16_000
const ALLOWED_EXTENSIONS = new Set(['.md', '.txt', '.json', '.csv', '.yaml', '.yml'])

export interface AiTaskPolicy {
  sources: string[]
  exclude: string[]
  tools: AiTaskTool[]
  destination: string
  maxDurationSec: number
  maxCostUsd: number
  maxSteps: number
  instructions?: string
}

export interface SourceDocument {
  ref: string
  title: string
  content: string
  updatedAt?: string
}

export type SourceAccessResult =
  | { ok: true; documents: SourceDocument[] }
  | { ok: false; kind: 'access-lost' | 'excluded' | 'not-permitted'; source: string; reason: string }

export interface AutomationSourceReader {
  /** Read one permitted source ref while enforcing exclusions and live access checks. */
  readSource: (sourceRef: string, policy: AiTaskPolicy) => Promise<SourceAccessResult>
  /** Recheck live readability right before a consequential action without mutating state. */
  checkAccess: (sourceRef: string, policy: AiTaskPolicy) => Promise<{ ok: true } | { ok: false; reason: string }>
}

export interface SampleSourceEntry {
  ref: string
  title?: string
  content: string
  /** Set when simulating revoked/expired source access. */
  accessError?: string
}

export function normalizeSourceRef(ref: string): string {
  return ref
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '')
}

function asStringList(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? [trimmed] : []
  }
  if (Array.isArray(value)) {
    return value
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter(Boolean)
  }
  return []
}

function isUnsafeRelativePath(raw: string): boolean {
  const normalized = normalizeSourceRef(raw)
  if (!normalized) return true
  if (normalized.startsWith('/') || /^[a-z]+:\/\//i.test(normalized) || normalized.startsWith('~')) return true
  if (normalized.includes('\0')) return true
  const segments = normalized.split('/')
  return segments.some((segment) => segment === '..')
}

function isExternalDestination(raw: string): boolean {
  const trimmed = raw.trim()
  return (
    /^[a-z]+:\/\//i.test(trimmed) ||
    /^@[a-z0-9_.-]+$/i.test(trimmed) ||
    /^(x|twitter|slack|email|gmail):/i.test(trimmed)
  )
}

/**
 * Exclusions always take precedence over permitted sources, including
 * semantic folder aliases like `journal` matching `time/.../journal/...`.
 */
export function isSourceExcluded(candidate: string, exclusions: readonly string[]): boolean {
  const target = normalizeSourceRef(candidate).toLowerCase()
  if (!target) return false
  const targetSegments = target.split('/')

  for (const raw of exclusions) {
    const pattern = normalizeSourceRef(raw).toLowerCase()
    if (!pattern) continue
    if (target === pattern) return true
    if (target.startsWith(`${pattern}/`)) return true
    if (!pattern.includes('/') && targetSegments.includes(pattern)) return true
    if (!pattern.includes('/') && targetSegments.some((seg) => seg === `${pattern}.md`)) return true
  }
  return false
}

/** Check whether a candidate ref falls inside at least one explicitly permitted source and is not excluded. */
export function isSourcePermitted(candidate: string, policy: Pick<AiTaskPolicy, 'sources' | 'exclude'>): boolean {
  const target = normalizeSourceRef(candidate).toLowerCase()
  if (!target || isUnsafeRelativePath(candidate)) return false
  if (isSourceExcluded(candidate, policy.exclude)) return false

  return policy.sources.some((raw) => {
    const allowed = normalizeSourceRef(raw).toLowerCase()
    if (!allowed) return false
    return target === allowed || target.startsWith(`${allowed}/`)
  })
}

export function defaultPrivateDestination(automationName: string): string {
  const slug = automationName.replace(/[^a-z0-9-]+/gi, '-').replace(/^-|-$/g, '') || 'automation'
  return `notes/automation-drafts/${slug}`
}

/**
 * Validate and normalize `automations:ai-task` charter arguments.
 * Enforces explicit permitted sources, tool allowlist (no external publishing),
 * private output destination, bounded time/cost limits, and setup-only separation.
 */
export function validateAiTaskArgs(
  args: Record<string, unknown>,
  automationName: string,
  options?: { setupOnlySources?: readonly string[] },
): { ok: true; policy: AiTaskPolicy } | { ok: false; gaps: AutomationCapabilityGap[] } {
  const gaps: AutomationCapabilityGap[] = []

  const sources = asStringList(args.sources).map(normalizeSourceRef).filter(Boolean)
  const exclude = asStringList(args.exclude).map(normalizeSourceRef).filter(Boolean)
  const rawTools = asStringList(args.tools)
  const tools = rawTools.length ? rawTools : [...DEFAULT_AI_TASK_TOOLS]
  const rawDestination =
    typeof args.destination === 'string' && args.destination.trim()
      ? args.destination.trim()
      : defaultPrivateDestination(automationName)

  if (!sources.length) {
    gaps.push({
      kind: 'missing-argument',
      summary: 'Permitted sources are required',
      detail: `${AI_TASK_COMMAND} needs at least one explicit permitted source in sources:.`,
      command: AI_TASK_COMMAND,
    })
  }

  for (const source of sources) {
    if (isUnsafeRelativePath(source)) {
      gaps.push({
        kind: 'permission',
        summary: `Source "${source}" is outside permitted notebook paths`,
        detail: `Permitted sources must be relative notebook paths without "..", "~", or URLs ("${source}").`,
        command: AI_TASK_COMMAND,
      })
    } else if (isSourceExcluded(source, exclude)) {
      gaps.push({
        kind: 'permission',
        summary: `Source "${source}" conflicts with exclude rules`,
        detail: `"${source}" appears in both permitted sources and exclusions. Remove it from one list before enabling.`,
        command: AI_TASK_COMMAND,
      })
    }
  }

  if (options?.setupOnlySources?.length) {
    for (const source of sources) {
      if (isSourceExcluded(source, options.setupOnlySources)) {
        gaps.push({
          kind: 'permission',
          summary: `Setup-only source "${source}" cannot be used on scheduled runs`,
          detail: `"${source}" was marked setup-only. Move it to future-run sources explicitly if scheduled runs should read it.`,
          command: AI_TASK_COMMAND,
        })
      }
    }
  }

  const allowedSet = new Set<string>(ALLOWED_AI_TASK_TOOLS)
  const validatedTools: AiTaskTool[] = []
  for (const toolName of tools) {
    if (!allowedSet.has(toolName)) {
      gaps.push({
        kind: 'permission',
        summary: `Tool "${toolName}" is not permitted in a private AI task`,
        detail: `Scheduled AI tasks may only use ${ALLOWED_AI_TASK_TOOLS.join(', ')}. External publishing or messaging requires separate authorization.`,
        command: AI_TASK_COMMAND,
      })
    } else if (!validatedTools.includes(toolName as AiTaskTool)) {
      validatedTools.push(toolName as AiTaskTool)
    }
  }

  if (isExternalDestination(rawDestination) || isUnsafeRelativePath(rawDestination)) {
    gaps.push({
      kind: 'permission',
      summary: 'Output destination must stay private inside your notebook',
      detail: `Destination "${rawDestination}" is not a valid relative private folder inside the notebook. External publishing is not allowed here.`,
      command: AI_TASK_COMMAND,
    })
  }

  const maxDurationSec = args.maxDurationSec === undefined ? DEFAULT_MAX_DURATION_SEC : Number(args.maxDurationSec)
  if (!Number.isFinite(maxDurationSec) || maxDurationSec <= 0 || maxDurationSec > MAX_DURATION_SEC_LIMIT) {
    gaps.push({
      kind: 'missing-argument',
      summary: 'Invalid run duration limit',
      detail: `maxDurationSec must be between 1 and ${MAX_DURATION_SEC_LIMIT} seconds.`,
      command: AI_TASK_COMMAND,
    })
  }

  const maxCostUsd = args.maxCostUsd === undefined ? DEFAULT_MAX_COST_USD : Number(args.maxCostUsd)
  if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0 || maxCostUsd > MAX_COST_USD_LIMIT) {
    gaps.push({
      kind: 'missing-argument',
      summary: 'Invalid run cost limit',
      detail: `maxCostUsd must be between 0.01 and ${MAX_COST_USD_LIMIT} USD.`,
      command: AI_TASK_COMMAND,
    })
  }

  const maxSteps = args.maxSteps === undefined ? DEFAULT_MAX_STEPS : Number(args.maxSteps)
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_STEPS_LIMIT) {
    gaps.push({
      kind: 'missing-argument',
      summary: 'Invalid step limit',
      detail: `maxSteps must be an integer between 1 and ${MAX_STEPS_LIMIT}.`,
      command: AI_TASK_COMMAND,
    })
  }

  if (gaps.length > 0) return { ok: false, gaps }

  const instructions =
    typeof args.instructions === 'string' && args.instructions.trim() ? args.instructions.trim() : undefined

  return {
    ok: true,
    policy: {
      sources,
      exclude,
      tools: validatedTools,
      destination: normalizeSourceRef(rawDestination),
      maxDurationSec,
      maxCostUsd,
      maxSteps,
      ...(instructions ? { instructions } : {}),
    },
  }
}

/** Verify a candidate absolute path stays strictly inside `root` (even across symlinks). */
async function ensureInsideRoot(
  root: string,
  candidate: string,
): Promise<{ ok: true; resolved: string } | { ok: false }> {
  const canonicalRoot = await realpath(root).catch(() => path.resolve(root))
  const resolved = path.resolve(canonicalRoot, candidate)
  const rel = path.relative(canonicalRoot, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false }

  // Walk up to the nearest existing ancestor to catch symlink escapes before reading or writing.
  let probe = resolved
  while (true) {
    try {
      const realProbe = await realpath(probe)
      const realRel = path.relative(canonicalRoot, realProbe)
      if (realRel.startsWith('..') || path.isAbsolute(realRel)) return { ok: false }
      return { ok: true, resolved }
    } catch {
      const parent = path.dirname(probe)
      if (parent === probe) return { ok: false }
      probe = parent
    }
  }
}

/** Recheck write authority before writing a private draft file to disk. */
export async function authorizePrivateDestination(
  notebookRoot: string,
  policy: AiTaskPolicy,
): Promise<{ ok: true; dir: string } | { ok: false; reason: string }> {
  if (!policy.tools.includes('write-private-draft')) {
    return { ok: false, reason: 'This automation is not permitted to write private drafts.' }
  }
  if (isExternalDestination(policy.destination) || isUnsafeRelativePath(policy.destination)) {
    return { ok: false, reason: `Destination "${policy.destination}" is not an allowed private notebook folder.` }
  }
  const inside = await ensureInsideRoot(notebookRoot, policy.destination)
  if (!inside.ok) {
    return { ok: false, reason: `Destination "${policy.destination}" escapes the notebook directory.` }
  }
  return { ok: true, dir: inside.resolved }
}

/** Read permitted notebook files/folders while blocking excluded, unpermitted, and symlink-escaped paths. */
export function createNotebookSourceReader(notebookRoot: string): AutomationSourceReader {
  const checkAccess = async (
    sourceRef: string,
    policy: AiTaskPolicy,
  ): Promise<{ ok: true } | { ok: false; reason: string }> => {
    const clean = normalizeSourceRef(sourceRef)
    if (!policy.tools.includes('read-sources')) {
      return { ok: false, reason: 'This automation is not permitted to read sources.' }
    }
    if (isSourceExcluded(clean, policy.exclude)) {
      return { ok: false, reason: `Source "${clean}" is explicitly excluded.` }
    }
    if (!isSourcePermitted(clean, policy)) {
      return { ok: false, reason: `Source "${clean}" is not in the permitted sources list.` }
    }
    const inside = await ensureInsideRoot(notebookRoot, clean)
    if (!inside.ok) {
      return { ok: false, reason: `Source "${clean}" resolves outside the notebook root.` }
    }
    try {
      await lstat(inside.resolved)
      const real = await realpath(inside.resolved)
      const rootReal = await realpath(notebookRoot).catch(() => path.resolve(notebookRoot))
      const rel = path.relative(rootReal, real)
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        return { ok: false, reason: `Source "${clean}" points outside the notebook root.` }
      }
      return { ok: true }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      const detail =
        code === 'EACCES' || code === 'EPERM'
          ? 'permission was denied'
          : code === 'ENOENT'
            ? 'it could not be found'
            : err instanceof Error
              ? err.message
              : 'it could not be read'
      return {
        ok: false,
        reason: `Lost access to permitted source "${clean}" (${detail}). Restore access or update permitted sources before the next run.`,
      }
    }
  }

  const readSource = async (sourceRef: string, policy: AiTaskPolicy): Promise<SourceAccessResult> => {
    const clean = normalizeSourceRef(sourceRef)
    if (!policy.tools.includes('read-sources')) {
      return { ok: false, kind: 'not-permitted', source: clean, reason: 'Reading sources is not permitted.' }
    }
    if (isSourceExcluded(clean, policy.exclude)) {
      return { ok: false, kind: 'excluded', source: clean, reason: `Source "${clean}" is excluded.` }
    }
    if (!isSourcePermitted(clean, policy)) {
      return { ok: false, kind: 'not-permitted', source: clean, reason: `Source "${clean}" is not permitted.` }
    }
    const access = await checkAccess(clean, policy)
    if (!access.ok) {
      return { ok: false, kind: 'access-lost', source: clean, reason: access.reason }
    }

    const inside = await ensureInsideRoot(notebookRoot, clean)
    if (!inside.ok) {
      return { ok: false, kind: 'not-permitted', source: clean, reason: `Source "${clean}" escapes notebook root.` }
    }

    const documents: SourceDocument[] = []
    const collect = async (absPath: string, relPath: string): Promise<void> => {
      if (documents.length >= MAX_FILES_PER_SOURCE) return
      const normalizedRel = normalizeSourceRef(relPath)
      if (isSourceExcluded(normalizedRel, policy.exclude)) return
      const stat = await lstat(absPath)
      if (stat.isSymbolicLink()) return
      if (stat.isDirectory()) {
        const entries = (await readdir(absPath)).sort()
        for (const entry of entries) {
          if (entry.startsWith('.')) continue
          await collect(path.join(absPath, entry), `${normalizedRel}/${entry}`)
          if (documents.length >= MAX_FILES_PER_SOURCE) break
        }
        return
      }
      if (!stat.isFile()) return
      const ext = path.extname(absPath).toLowerCase()
      if (ext && !ALLOWED_EXTENSIONS.has(ext)) return
      const text = await readFile(absPath, 'utf8')
      documents.push({
        ref: normalizedRel,
        title: path.basename(absPath, ext || undefined),
        content: text.slice(0, MAX_CHARS_PER_DOCUMENT),
      })
    }

    try {
      await collect(inside.resolved, clean)
      return { ok: true, documents }
    } catch (err) {
      return {
        ok: false,
        kind: 'access-lost',
        source: clean,
        reason: `Could not read permitted source "${clean}": ${err instanceof Error ? err.message : String(err)}. Check permissions and try again.`,
      }
    }
  }

  return { readSource, checkAccess }
}

/**
 * Sample/virtual source reader enforcing the exact same inclusion, exclusion,
 * and lost-access rules as the notebook filesystem reader.
 */
export function createSampleSourceReader(entries: readonly SampleSourceEntry[]): AutomationSourceReader {
  const normalizedEntries = entries.map((entry) => ({
    ...entry,
    ref: normalizeSourceRef(entry.ref),
  }))

  const matching = (sourceRef: string) => {
    const clean = normalizeSourceRef(sourceRef).toLowerCase()
    return normalizedEntries.filter(
      (entry) => entry.ref.toLowerCase() === clean || entry.ref.toLowerCase().startsWith(`${clean}/`),
    )
  }

  const checkAccess = async (
    sourceRef: string,
    policy: AiTaskPolicy,
  ): Promise<{ ok: true } | { ok: false; reason: string }> => {
    const clean = normalizeSourceRef(sourceRef)
    if (!policy.tools.includes('read-sources')) {
      return { ok: false, reason: 'This automation is not permitted to read sources.' }
    }
    if (isSourceExcluded(clean, policy.exclude)) {
      return { ok: false, reason: `Source "${clean}" is explicitly excluded.` }
    }
    if (!isSourcePermitted(clean, policy)) {
      return { ok: false, reason: `Source "${clean}" is not in the permitted sources list.` }
    }
    const found = matching(clean)
    if (!found.length) {
      return {
        ok: false,
        reason: `Lost access to permitted source "${clean}" (source unavailable). Reconnect or update permitted sources before the next run.`,
      }
    }
    const broken = found.find((entry) => entry.accessError)
    if (broken) {
      return {
        ok: false,
        reason: `Lost access to permitted source "${broken.ref}": ${broken.accessError}. Reconnect or update permitted sources before the next run.`,
      }
    }
    return { ok: true }
  }

  const readSource = async (sourceRef: string, policy: AiTaskPolicy): Promise<SourceAccessResult> => {
    const clean = normalizeSourceRef(sourceRef)
    if (!policy.tools.includes('read-sources')) {
      return { ok: false, kind: 'not-permitted', source: clean, reason: 'Reading sources is not permitted.' }
    }
    if (isSourceExcluded(clean, policy.exclude)) {
      return { ok: false, kind: 'excluded', source: clean, reason: `Source "${clean}" is excluded.` }
    }
    if (!isSourcePermitted(clean, policy)) {
      return { ok: false, kind: 'not-permitted', source: clean, reason: `Source "${clean}" is not permitted.` }
    }
    const access = await checkAccess(clean, policy)
    if (!access.ok) {
      return { ok: false, kind: 'access-lost', source: clean, reason: access.reason }
    }
    const documents = matching(clean)
      .filter((entry) => !isSourceExcluded(entry.ref, policy.exclude))
      .map((entry) => ({
        ref: entry.ref,
        title: entry.title ?? path.basename(entry.ref),
        content: entry.content.slice(0, MAX_CHARS_PER_DOCUMENT),
      }))
    return { ok: true, documents }
  }

  return { readSource, checkAccess }
}
