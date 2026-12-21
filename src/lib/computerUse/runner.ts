import { Buffer } from 'node:buffer'
import { link, lstat, open, realpath, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { DIR_DESKTOP } from '#config'
import { missing, withProcessLockAt } from '#lib/jobs/files.ts'
import { digest, documentText, matchesDocument, normalized, readArtifact } from './files.ts'
import { computerRoot, fileResource, NotSubmitted, runOperation } from './journal.ts'
import { macDriver } from './mac/driver.ts'
import { LocalBlock, type NativeDriver, type Session } from './mac/protocol.ts'
import type { Planner, Progress } from './operator/contract.ts'
import { operate } from './operator/run.ts'
import { Procedures } from './procedures.ts'
import { computerRequest, features, missingPermission, type ComputerRequest, type Features } from './request.ts'
import { artifactSchema, checkActive, taskResult, type Artifact, type Evidence, type TaskResult } from './result.ts'

export interface ComputerHost {
  callId: string
  planId?: string
  signal?: AbortSignal
  download?: (callId: string) => Artifact | undefined
  driver?: NativeDriver
  planner?: Planner
  review?: <T>(run: () => Promise<T>) => Promise<T>
  progress?: (event: Progress) => void
  directory?: string
  desktop?: string
  permissions?: () => Features
}
export { computerRoot }

async function vacant(file: string) {
  try {
    await lstat(file)
  } catch (error) {
    if (missing(error)) return
    throw error
  }
  throw new NotSubmitted('The requested Desktop file already exists. Choose a new PDF name. Nothing was overwritten.')
}

async function publish(file: string, bytes: Buffer, signal: AbortSignal, authorize: () => Promise<void>) {
  const parent = path.dirname(file)
  const staging = path.join(parent, '.sky-' + crypto.randomUUID() + '.tmp')
  const temp = await open(staging, 'wx', 0o600)
  try {
    await temp.writeFile(bytes)
    await temp.sync()
    try {
      await authorize()
      checkActive(signal)
    } catch {
      throw new NotSubmitted(
        'Export stopped before publication. The Desktop file was not created. Check the original and try again.',
      )
    }
    await link(staging, file)
    const folder = await open(parent, 'r')
    try {
      await folder.sync()
    } finally {
      await folder.close()
    }
  } finally {
    await temp.close()
    await unlink(staging)
  }
}

async function physical(session: Session, attempt: string) {
  try {
    return await session.perform(attempt)
  } catch (error) {
    if (error instanceof LocalBlock) throw new NotSubmitted(error.message)
    throw error
  }
}

async function runSelected(req: ComputerRequest, host: ComputerHost, signal: AbortSignal) {
  const driver = host.driver ?? macDriver
  const directory = host.directory ?? computerRoot
  const check = () => {
    checkActive(signal)
    const missing = missingPermission(req, (host.permissions ?? features)())
    if (missing)
      throw new LocalBlock(
        'Enable experimental.computerUse.' + missing + ' in local Sky settings before starting this operation.',
      )
  }
  check()
  const input = req.downloadCall ? host.download?.(req.downloadCall) : undefined
  if (
    req.downloadCall &&
    (!input ||
      input.kind !== 'text' ||
      !input.document?.origin ||
      input.document.id !== req.documentId ||
      input.document.revision !== req.revision)
  )
    throw new LocalBlock('Choose a checked plain text download with the matching report ID and revision in this chat.')
  const checkInput = async () => {
    if (!input) return
    const file = await readArtifact(input.path, input.digest, 250000).catch(() => undefined)
    if (!file) throw new LocalBlock('The downloaded file changed or moved. Check it again before continuing.')
    if (
      req.documentId &&
      req.revision &&
      !matchesDocument(await documentText(file.data, 'text'), req.documentId, req.revision)
    )
      throw new LocalBlock('The download does not match the requested report and revision.')
  }
  await checkInput()
  const desktop = host.desktop ?? DIR_DESKTOP
  if (req.output && (await realpath(desktop)) !== desktop)
    throw new LocalBlock('Choose an ordinary local Desktop folder before exporting.')
  const output = req.output ? path.join(desktop, req.output) : undefined
  const { action, objective, field, documentId, revision, app } = req
  check()
  const session = await driver.select(
    {
      action,
      objective,
      app,
      field,
      documentId,
      revision,
      output: req.output,
      inputDigest: input?.digest,
      inputFile: input?.path,
    },
    signal,
  )
  try {
    check()
    const selected = session.selected
    if (input && selected.digest !== input.digest)
      throw new LocalBlock('Open the exact downloaded report in TextEdit and select that window.')
    const source = selected.app + ' — ' + selected.window
    const configuration = selected.configuration
    if (action === 'inspect' || action === 'locate')
      return taskResult('completed', source + '. ' + selected.answer, [{ check: 'window', source, configuration }])
    if (!selected.digest || selected.app !== 'TextEdit') throw new LocalBlock('Select a plain text report in TextEdit.')
    if (action === 'select' || action === 'next') {
      let answer: string | undefined
      return await runOperation({
        directory,
        resource: 'selection:' + selected.digest,
        binding: JSON.stringify([host.callId, action, field]),
        callId: host.callId,
        planId: host.planId,
        signal,
        repeatable: true,
        prepare: async () => undefined,
        dispatch: async (attempt) => {
          check()
          answer = (await physical(session, attempt)).answer
          return 'verified-selection'
        },
        verify: async (result) => (result ? { check: 'selection', source, configuration } : undefined),
        complete: 'Checked the new selection in ' + source + '.',
        recovery:
          'Input may have been delivered to ' +
          source +
          '. Check the insertion point or selection before another action.',
      }).then((r) => (r.success && answer ? { ...r, report: answer } : r))
    }
    if (!output || !documentId || !revision || !selected.textDigest || selected.revision !== revision)
      throw new LocalBlock('Select the exact requested revision in TextEdit.')
    const procedures = new Procedures(directory)
    if (action === 'preview') await vacant(output)
    const replay = await procedures.resolve(req, selected, host.planId)
    const started = performance.now()
    if (action === 'preview')
      return taskResult(
        'completed',
        'The selected report matches revision ' + revision + '. The destination is available. No export was made.',
        [{ check: 'preview', source }],
      )
    const verifiedPDF = async (bytes: Buffer) => {
      const text = await documentText(bytes, 'pdf')
      if (digest(normalized(text)) !== selected.textDigest || !matchesDocument(text, documentId, revision))
        throw new Error('PDF contents differ.')
    }
    const result = await runOperation({
      directory,
      resource: fileResource(output),
      binding: JSON.stringify([selected.digest, documentId, revision, 'pdf', input?.document?.origin]),
      callId: host.callId,
      planId: host.planId,
      signal,
      prepare: async () => {
        await vacant(output)
        return undefined
      },
      dispatch: async (attempt, checkpoint) => {
        check()
        if (replay)
          await replay.recheck().catch(() => {
            throw new NotSubmitted('The procedure is no longer active. Check the reviewed version.')
          })
        const rendered = await physical(session, attempt)
        if (!rendered.pdf) throw new NotSubmitted('The editor returned no PDF. Check the selected document.')
        const data = Buffer.from(rendered.pdf, 'base64')
        try {
          await verifiedPDF(data)
          await checkInput()
          check()
        } catch {
          throw new NotSubmitted(
            'The PDF could not be verified against the selected revision. No file was published. Check the source and try a manual export.',
          )
        }
        const hash = digest(data)
        await checkpoint(hash)
        check()
        await publish(output, data, signal, async () => {
          await checkInput()
          check()
          if (!session.authorizePublication) throw new Error('The helper cannot recheck publication.')
          await replay?.recheck()
          await session.authorizePublication()
          check()
        })
        return hash
      },
      verify: async (proof) => {
        if (!proof) return
        const { artifact, data } = await readArtifact(output, proof)
        await verifiedPDF(data)
        artifact.document = { id: documentId, revision, origin: input?.document?.origin }
        return { check: 'export', source, configuration, artifact }
      },
      complete: 'Verified ' + documentId + ' revision ' + revision + ' in ' + output + '.',
      recovery:
        'The export to ' +
        output +
        ' is unresolved. Inspect that file and choose the same report to check it again. Sky will not repeat the export.',
    })
    await replay?.record(result.success).catch(() => undefined)
    if (result.success && req.saveAs) {
      try {
        const version = await procedures.offer(
          req.saveAs,
          selected,
          !!input,
          async (details) => {
            check()
            const review = await driver.select(
              { action: 'review', objective: 'Save reviewed export procedure', details },
              signal,
            )
            review.close()
            check()
          },
          Math.round(performance.now() - started),
        )
        result.report += ' Saved ' + req.saveAs + ' version ' + version + '.'
        result.verified.push({ check: 'procedure', source: req.saveAs + ' v' + version })
      } catch {
        return taskResult(
          'partial',
          result.report + ' The procedure was not saved. Review it locally to enable reuse.',
          result.verified,
        )
      }
    }
    return result
  } finally {
    session.close()
  }
}

export async function runComputerTask(raw: unknown, host: ComputerHost): Promise<TaskResult> {
  const parsed = computerRequest.safeParse(raw)
  if (!parsed.success) return taskResult('blocked', 'Check the computer request. ' + parsed.error.issues[0]?.message)
  const request = parsed.data
  const limit = AbortSignal.timeout(120000)
  const signal = host.signal ? AbortSignal.any([limit, host.signal]) : limit
  try {
    if (request.action === 'task') {
      const open = (host.driver ?? macDriver).open
      if (!open) throw new LocalBlock('Install the updated Mac helper to use desktop tasks.')
      const execute = () => operate(request, host, signal, open)
      return request.mode === 'background' || request.mode === 'foreground'
        ? await withProcessLockAt(path.join(host.directory ?? computerRoot, 'writer'), execute)
        : await execute()
    }
    const run = () => runSelected(request, host, signal)
    return ['export', 'select', 'next'].includes(request.action)
      ? await withProcessLockAt(path.join(host.directory ?? computerRoot, 'writer'), run)
      : await run()
  } catch (error) {
    if (signal.aborted)
      return taskResult('partial', 'Computer task stopped. Check the window and destination before continuing.')
    if (error instanceof LocalBlock || error instanceof NotSubmitted) return taskResult('blocked', error.message)
    return taskResult(
      'blocked',
      'Sky could not verify this computer task. Check the Mac helper, selected window and local recovery records before continuing.',
    )
  }
}

export function singleArtifact(output: unknown, check: Evidence['check']): Artifact | undefined {
  const task = output as TaskResult | undefined
  if (
    task?.outcome !== 'completed' ||
    task.success !== true ||
    !Array.isArray(task.verified) ||
    !Array.isArray(task.files)
  )
    return
  const items = task.verified.filter((e) => e.check === check && e.artifact && task.files.includes(e.artifact.path))
  return items.length === 1 ? artifactSchema.safeParse(items[0].artifact).data : undefined
}
