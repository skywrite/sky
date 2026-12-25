import { generateText, Output } from 'ai'
import { z } from 'zod'
import { presentationUrl } from '#lib/google/slides.ts'
import type { ResolvedModel } from '#shared/ai/models.ts'

const assessment = z.object({
  firstFocus: z.string().trim().min(1).max(300),
  takeaway: z.string().trim().min(1).max(400),
  verdict: z.enum(['pass', 'revise', 'redesign']),
  reason: z.string().trim().min(1).max(500),
  change: z.string().trim().max(500),
})

export type CreativeReview = z.infer<typeof assessment> | { verdict: 'unreviewed'; reason: string }

/** A blind read. No mission, notes, author rationale, example images or previous verdicts enter this call. */
export async function reviewCreative(
  model: ResolvedModel,
  png: Uint8Array,
  instruction: string,
  abortSignal: AbortSignal,
): Promise<CreativeReview> {
  const { output } = await generateText({
    ...model,
    abortSignal,
    system: instruction,
    messages: [{ role: 'user', content: [{ type: 'file', data: png, mediaType: 'image/png' }] }],
    output: Output.object({ schema: assessment }),
  })
  if (output.verdict !== 'pass' && !output.change) throw new Error('Missing design correction')
  return output
}

/** A writer can end its turn without fixing a rejection. Carry unresolved decisions into the saved report. */
export class CreativeReviewLog {
  private readonly pending = new Map<string, Map<string, CreativeReview>>()

  record(presentationId: string, slideId: string, review: CreativeReview) {
    const slides = this.pending.get(presentationId) ?? new Map<string, CreativeReview>()
    if (review.verdict === 'pass') slides.delete(slideId)
    else slides.set(slideId, review)
    this.pending.set(presentationId, slides)
  }

  recheck(presentationId: string, slideId: string, review: CreativeReview) {
    // A read can recover a missing review. A rejected design needs an actual edit.
    if (this.pending.get(presentationId)?.get(slideId)?.verdict === 'unreviewed')
      this.record(presentationId, slideId, review)
  }

  remove(presentationId: string, slideId: string) {
    this.pending.get(presentationId)?.delete(slideId)
  }

  finishReport(report: string): string {
    const issues: string[] = []
    for (const [presentationId, slides] of this.pending) {
      for (const [id, review] of slides) {
        const url = `${presentationUrl(presentationId)}#slide=id.${encodeURIComponent(id)}`
        const detail = review.verdict === 'unreviewed' ? review.reason : `${review.reason} ${review.change}`
        issues.push(`- ${id} (${review.verdict}) — ${detail} ${url}`)
      }
    }
    if (!issues.length) return report
    const count = issues.length === 1 ? 'one slide' : `${issues.length} slides`
    return `${report}\n\nCreative review is still open on ${count}.\n${issues.join('\n')}`
  }
}
