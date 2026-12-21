import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { documentText, matchesDocument, readArtifact } from '#lib/computerUse/files.ts'
import { computerRoot, fileResource, NotSubmitted, runOperation } from '#lib/computerUse/journal.ts'
import type { Artifact, Evidence, TaskResult } from '#lib/computerUse/result.ts'
import type { BrowserReport } from './outcome.ts'

export const expectedDownload = z
  .object({
    origin: z
      .string()
      .url()
      .refine((v) => {
        try {
          const u = new URL(v)
          return u.origin === v && u.protocol === 'https:'
        } catch {
          return false
        }
      }),
    documentId: z.string().trim().min(1).max(120),
    revision: z
      .string()
      .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/)
      .max(64),
    format: z.enum(['text', 'pdf']),
    destination: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .refine((v) => path.isAbsolute(v) && path.normalize(v) === v)
      .optional()
      .describe('Exact final file path if the task requests publication outside the task folder.'),
  })
  .strict()
export type ExpectedDownload = z.infer<typeof expectedDownload>

export function requestsDownload(objective: string) {
  const withoutLinks = objective
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\b(?:do not|don’t|don't|never|without) download(?:ing)?\b/gi, '')
  return /\bdownload(?:ing)?\b(?!\s+(?:link|button|icon|menu|status|history|page|option|speed|limit|location)\b)/i.test(
    withoutLinks,
  )
}
const receipts = z.object({
  downloads: z.array(z.object({ name: z.string(), digest: z.string(), origin: z.string() })),
})
export const missingDownload =
  'Sky could not verify a new download for this task. Check the file, its source and revision before retrying.'

/** A page or a screenshot can contain a convincing download message. Only accept worker receipts
 * or files actually collected from the legacy driver. Never count a directory listing as evidence. */
export class DownloadChecks {
  readonly required: boolean
  private readonly received = new Map<string, { digest: string; origin: string }>()
  private readonly moved = new Map<string, string>()
  private readonly existing: Promise<Set<string> | undefined>
  private readonly pdf: boolean
  private readonly published = new Map<string, Evidence>()
  private incomplete?: TaskResult
  disagreement = false
  constructor(
    private readonly dir: string,
    objective: string,
    private readonly expected?: ExpectedDownload,
    private readonly host?: { callId: string; planId?: string; signal?: AbortSignal; directory?: string },
  ) {
    this.required = !!expected || requestsDownload(objective)
    this.pdf = expected ? expected.format === 'pdf' : /\bpdfs?\b/i.test(objective)
    this.existing = readdir(dir).then(
      (files) => new Set(files),
      () => undefined,
    )
  }
  async observe(structured: unknown, claimed: string[] = []) {
    const existing = await this.existing
    if (!existing) return
    const parsed = receipts.safeParse(structured)
    for (const item of parsed.data?.downloads ?? []) {
      if (path.basename(item.name) !== item.name || item.name === '.' || item.name === '..' || existing.has(item.name))
        continue
      this.received.set(path.resolve(this.dir, item.name), item)
    }
    for (const file of claimed) {
      if (path.dirname(path.resolve(file)) !== path.resolve(this.dir) || existing.has(path.basename(file))) continue
      const got = await readArtifact(file).catch(() => undefined)
      if (got) this.received.set(path.resolve(file), { digest: got.artifact.digest, origin: 'browser' })
    }
  }
  saved(from: string, to: string) {
    this.moved.set(path.resolve(this.dir, from), to)
  }
  private async validate(source: string): Promise<Artifact | undefined> {
    const receipt = this.received.get(source)
    const check = this.expected
    if (!receipt || (check && receipt.origin !== check.origin)) return
    const { artifact, data } = await readArtifact(this.moved.get(source) ?? source, receipt.digest)
    if (check && artifact.kind !== check.format) return
    if (this.pdf && artifact.kind !== 'pdf') return
    if (artifact.kind !== 'file') {
      const text = await documentText(data, artifact.kind)
      if (check && !matchesDocument(text, check.documentId, check.revision)) return
    }
    if (check) artifact.document = { id: check.documentId, revision: check.revision, origin: check.origin }
    return artifact
  }
  accepts(destination: string) {
    if (!this.expected) return true
    return this.expected.destination
      ? this.expected.destination === destination
      : path.dirname(destination) === path.resolve(this.dir)
  }
  async beforeSave(source: string) {
    if (!this.required) return true
    return !!(await this.validate(path.resolve(this.dir, source)).catch(() => undefined))
  }
  /** Record a checked save before moving the first byte. Only the actual returned path may satisfy it. */
  async publish(source: string, destination: string, send: () => Promise<void>) {
    if (!this.accepts(destination)) return 'Choose the exact agreed download destination. No file was moved.'
    const receipt = this.received.get(source)
    if (this.required && !receipt) return missingDownload
    if (!this.required || !receipt || !this.host) {
      await send()
      return
    }
    const outcome = await runOperation({
      directory: this.host.directory ?? computerRoot,
      resource: fileResource(destination),
      binding: JSON.stringify([receipt.origin, receipt.digest, this.expected?.documentId, this.expected?.revision]),
      signal: this.host.signal,
      callId: this.host.callId,
      planId: this.host.planId,
      prepare: async () => receipt.digest,
      dispatch: async () => {
        if (!(await this.beforeSave(source))) throw new NotSubmitted(missingDownload)
        this.host?.signal?.throwIfAborted()
        await send()
        return receipt.digest
      },
      verify: async (proof) => {
        if (!proof) return
        const { artifact } = await readArtifact(destination, proof)
        return { check: 'download', source: receipt.origin, artifact }
      },
      complete: 'Verified the saved download.',
      recovery: 'A download may have moved to ' + destination + '. Check that destination before retrying.',
    })
    if (!outcome.success) {
      this.incomplete = outcome
      return outcome.report
    }
    this.saved(source, destination)
    this.published.set(source, outcome.verified[0]!)
    return undefined
  }
  async verify(
    report: BrowserReport,
    stage: 'collected' | 'final' = 'final',
  ): Promise<BrowserReport & Pick<TaskResult, 'unresolved'> & { verified?: Evidence[] }> {
    if (this.incomplete)
      return {
        outcome: this.incomplete.outcome,
        report: this.incomplete.report,
        unresolved: this.incomplete.unresolved,
      }
    if (!this.required || report.outcome !== 'completed') return report
    const verified: Evidence[] = []
    for (const [source, receipt] of this.received) {
      const artifact = await this.validate(source).catch(() => undefined)
      if (artifact && (stage === 'collected' || this.accepts(artifact.path)))
        verified.push({ ...this.published.get(source), check: 'download', source: receipt.origin, artifact })
    }
    if (!verified.length || (this.expected && verified.length !== 1)) {
      this.disagreement = true
      return { outcome: 'partial', report: missingDownload }
    }
    return { ...report, verified }
  }
}
