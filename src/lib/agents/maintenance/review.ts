import { z } from 'zod'
import type { Installation } from '#lib/upgrade/state.ts'
import { terminalResult } from '../terminal/outcome.ts'
import { currentDuty, dutyId, grant, questionRevision, replyToDuty } from './duty.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const target = z.string().regex(/^[a-f0-9]{40}$/)
export const updateAnswer = z.strictObject({ target, revision: digest, answer: z.string().trim().min(1).max(1200) })
export type UpdateAnswer = z.infer<typeof updateAnswer>
export const updateReview = z.strictObject({
  agent: z.string().max(40),
  id: digest,
  target,
  revision: digest.optional(),
  answered: z.boolean(),
  summary: z.string().max(2400),
  evidence: z.string().max(40000),
})
export type UpdateReview = z.infer<typeof updateReview>

/** Private, on-demand evidence only. Exclude the terminal requests, owner reply and permission token. */
export function dutyEvidence(duty: NonNullable<Awaited<ReturnType<typeof currentDuty>>>) {
  return duty.missions
    .slice(0, 3)
    .map(({ mode, result }) => {
      const title = mode === 'repair' ? 'Repair' : 'Diagnosis'
      const saved = terminalResult.safeParse(result).data
      if (!saved) return title + ' — no confirmed result. Check for partial changes.'
      const list = (label: string, lines: string[]) =>
        lines.length
          ? label +
            '\n' +
            lines
              .map((line) => '• ' + line)
              .join('\n')
              .slice(0, 1600)
          : ''
      return [
        title + ' · ' + saved.outcome,
        saved.report.slice(0, 2400),
        list('Changes', saved.changes),
        list('Checks', saved.checks),
        list('Evidence', saved.evidence),
        saved.rollback && 'How to Undo\n' + saved.rollback,
        list('Still Open', saved.outstanding),
      ]
        .filter(Boolean)
        .join('\n\n')
    })
    .join('\n\n')
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (char === '\n' ? char : ' '))
}

export async function reviewUpdate(
  install: Installation,
  agent: string,
  id: string,
  input?: UpdateAnswer,
): Promise<UpdateReview | undefined> {
  const duty = await currentDuty(install)
  if (!duty || dutyId(duty) !== id) return
  const access = await grant(install)
  const revision = questionRevision(duty, access)
  const result = updateReview.parse({
    agent,
    id,
    target: duty.target,
    revision,
    answered: !!access && access === duty.reply?.access,
    summary: duty.summary,
    evidence: dutyEvidence(duty),
  })
  if (!input) return result
  if (input.target !== duty.target || revision !== input.revision) return
  await replyToDuty(install, duty.target, input.answer, input.revision)
  return { ...result, revision: undefined, answered: true }
}
