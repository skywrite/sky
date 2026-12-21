import { mkdir, open, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { missing, withProcessLockAt, writeJson } from '#lib/jobs/files.ts'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import { digest } from './files.ts'
import { checkActive, taskResult, type Evidence, type TaskResult } from './result.ts'

export const computerRoot = path.join(DIR_SKY_LOCAL, 'computer-use')
export const fileResource = (file: string) => 'file:' + path.resolve(file).normalize('NFC').toLowerCase()
const recordSchema = z
  .object({
    version: z.literal(1),
    operation: z.string(),
    attempt: z.number().int().positive(),
    origin: z.string(),
    plan: z.string().optional(),
    updated: z.string(),
    state: z.enum(['pending', 'verified', 'rejected']),
    proof: z.string().max(512).optional(),
  })
  .strict()
type RecordState = z.infer<typeof recordSchema>
export interface Operation {
  directory: string
  /** Stable across conversations. Never store the target name or user input in the journal. */
  resource: string
  binding: string
  callId: string
  planId?: string
  signal?: AbortSignal
  /** Returns a compact check, e.g. a file digest, that can recover a lost response. */
  prepare: () => Promise<string | undefined>
  dispatch: (attempt: string, checkpoint: (proof: string) => Promise<void>) => Promise<string | undefined>
  repeatable?: boolean
  verify: (proof: string | undefined) => Promise<Evidence | undefined>
  complete: string
  recovery: string
}

/** A driver can use this only when it knows the request never reached the target. */
export class NotSubmitted extends Error {}
async function persist(file: string, data: RecordState) {
  await writeJson(file, recordSchema.parse(data), undefined, { sync: true })
  const dir = await open(path.dirname(file), 'r')
  try {
    await dir.sync()
  } finally {
    await dir.close()
  }
}

/** Serialize the reservation, never a wait for a person. A lost response leaves a durable pending record.
 * A second process can reconcile by reading a receipt but cannot resubmit the operation. */
export async function runOperation(op: Operation): Promise<TaskResult> {
  const root = path.join(op.directory, 'operations')
  const resource = digest(op.resource)
  const operation = digest(JSON.stringify([resource, op.binding]))
  const file = path.join(root, resource + '.json')
  const lock = path.join(root, 'locks', resource)
  const read = async () => {
    try {
      return recordSchema.parse(JSON.parse(await readFile(file, 'utf8')))
    } catch (error) {
      if (missing(error)) return undefined
      throw error
    }
  }
  let pending: RecordState | undefined
  const unclear = (r: RecordState) =>
    taskResult('partial', op.recovery, [], { unresolved: [{ operation: r.operation, attempt: r.attempt }] })
  try {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const reserve = await withProcessLockAt(lock, async () => {
      checkActive(op.signal)
      const current = await read()
      if (
        current &&
        current.state !== 'rejected' &&
        !(
          op.repeatable &&
          current.state === 'verified' &&
          (current.operation !== operation || current.origin !== digest(op.callId))
        )
      )
        return { fresh: false, current }
      const proof = await op.prepare()
      checkActive(op.signal)
      const next: RecordState = {
        version: 1,
        operation,
        attempt: (current?.attempt ?? 0) + 1,
        origin: digest(op.callId),
        plan: op.planId ? digest(op.planId) : undefined,
        state: 'pending',
        proof,
        updated: instantNow(),
      }
      // Archive the prior attempt before its slot can be reused, including positive rejections.
      if (current) await persist(path.join(root, resource + '.' + current.attempt + '.json'), current)
      await persist(file, next)
      return { fresh: true, current: next }
    })
    const { current, fresh } = reserve
    if (current.operation !== operation)
      return taskResult('blocked', 'Another operation owns this destination. Inspect it or choose a new destination.')
    pending = current
    const update = async (state: RecordState['state'], proof?: string) =>
      withProcessLockAt(lock, async () => {
        const previous = await read()
        if (previous?.operation !== operation || previous.attempt !== current.attempt || previous.state !== 'pending') {
          if (
            previous?.state === 'verified' &&
            state === 'verified' &&
            previous.operation === operation &&
            previous.proof === proof
          )
            return
          throw new Error('Operation changed.')
        }
        await persist(file, { ...current, state, proof, updated: instantNow() })
      })
    let proof = current.proof
    if (fresh) {
      try {
        if (op.signal?.aborted) throw new NotSubmitted('Stopped before dispatch.')
        const receipt = await op.dispatch(operation + '-' + current.attempt, async (value) => {
          await update('pending', value)
          proof = value
        })
        if (receipt !== undefined && receipt !== proof) {
          proof = receipt
          await update('pending', proof)
        }
      } catch (error) {
        if (error instanceof NotSubmitted) {
          await update('rejected')
          return taskResult('blocked', error.message)
        }
        return unclear(current)
      }
    }
    const evidence = await op.verify(proof)
    if (!evidence) return unclear(current)
    if (current.state !== 'verified') await update('verified', proof)
    const checked = { ...evidence, operation, attempt: current.attempt }
    if (op.signal?.aborted) return taskResult('partial', 'Stopped. The change was verified before stopping.', [checked])
    return taskResult('completed', op.complete, [checked])
  } catch (error) {
    if (pending) return unclear(pending)
    if (op.signal?.aborted) return taskResult('partial', 'Stopped before dispatch.')
    return taskResult(
      'blocked',
      error instanceof NotSubmitted
        ? error.message
        : 'Could not safely reserve this operation. Check the local recovery record and destination. No action was sent.',
    )
  }
}

/** Inspect an earlier pending operation under the same reservation lock, without submitting a new command. */
export async function reconcileOperation(directory: string, key: string, verified: (proof?: string) => boolean) {
  const resource = digest(key)
  const root = path.join(directory, 'operations')
  const file = path.join(root, resource + '.json')
  return withProcessLockAt(path.join(root, 'locks', resource), async () => {
    let record: RecordState
    try {
      record = recordSchema.parse(JSON.parse(await readFile(file, 'utf8')))
    } catch (error) {
      if (missing(error)) return
      throw error
    }
    if (record.state !== 'pending') return
    const reference = { operation: record.operation, attempt: record.attempt }
    if (!verified(record.proof)) return { ...reference, verified: false }
    await persist(file, { ...record, state: 'verified', updated: instantNow() })
    return { ...reference, verified: true }
  })
}
