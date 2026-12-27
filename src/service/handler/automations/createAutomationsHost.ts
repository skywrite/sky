import * as path from 'node:path'
import { getManifest } from '#commands/all/cli/_commandsManifest.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import { commandOutcome } from '#lib/automations/commandOutcome.ts'
import { createAutomationDeliveryLedger } from '#lib/automations/deliveryLedger.ts'
import { invokeAutomation } from '#lib/automations/invoke.ts'
import { runAutomationSetup } from '#lib/automations/setup.ts'
import type { AvailableConnection, ExistingAutomationSummary } from '#lib/automations/setupTypes.ts'
import { createNotebookSourceReader, type AutomationSourceReader } from '#lib/automations/sources.ts'
import { runAutomationTrial } from '#lib/automations/trial.ts'
import { validateAutomationCharter, type CommandParamSpec } from '#lib/automations/validate.ts'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { hash, withLock } from '#lib/outbox/files.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import type { ResolvedModel } from '#shared/ai/models.ts'
import type { AIUsageRecord } from '#shared/ai/usageLog.ts'
import type * as ConfigModule from '#shared/config.ts'
import { exists, outputFile, readTextFile, rename } from '#shared/fs/mod.ts'
import { loadAutomationDir } from '#shared/models/Automation/loadAutomationDir.ts'
import Automation from '#shared/models/Automation/mod.ts'
import { setAutomationStatus } from '#shared/models/Automation/setStatus.ts'
import { describeTrigger, frameOf, resolveNow } from '#shared/models/Automation/trigger.ts'
import { instantNow, PlainDate } from '#universal/dates/nbdt/mod.ts'
import { defaultTrashDir } from '../attachments/keep.ts'
import { automationCommands, configureAutomation, setupFromCharter } from './configure.ts'
import { createAutomationDraftStore } from './drafts.ts'
import type {
  AutomationsReport,
  AutomationsRoutesOptions,
  CreateOutcome,
  DraftReport,
  RunNowReport,
  SaveOutcome,
} from './mod.ts'

export interface AutomationsHostOptions {
  connections?: () => Promise<AvailableConnection[]>
  trashDir?: string
  /** Optional seam for injecting custom/sample source readers in tests. */
  sourceReader?: AutomationSourceReader
  /** Optional model override for safe trial execution in tests. */
  trialModel?: ResolvedModel
  /** Optional cost estimator override for safe trial execution in tests. */
  estimateCostUsd?: (records: readonly AIUsageRecord[]) => number
}

interface OperationReceipt {
  kind: 'create' | 'save'
  name: string
  contentsHash: string
  at: string
}

/**
 * The automations page over the real notebook: reads are one in-process
 * automations:status run per request, so the page and the CLI can never
 * disagree; preview, conversational setup, creation, and edits all share
 * the same command, argument, schedule, and permission validation gate.
 */
export function createAutomationsHost(
  config: typeof ConfigModule,
  env: Record<string, string>,
  hostOptions?: AutomationsHostOptions,
): AutomationsRoutesOptions {
  const service = () => new CommandService(CommandContext.server(config, env))
  const { automationsDir: managedDir, stateDir } = workstreamStoragePaths(config)
  const load = () => loadAutomationDir(config.DIR_AUTOMATIONS, [managedDir])
  // Migration and charter edits must agree on the current file before a rename can publish a late notebook copy.
  const write = <T>(action: () => Promise<T>) => withLock(path.join(stateDir, 'storage.lock'), action)
  const drafts = createAutomationDraftStore(stateDir, hostOptions?.trashDir ?? defaultTrashDir(stateDir))
  const deliveryLedger = createAutomationDeliveryLedger(stateDir)
  const sourceReader = hostOptions?.sourceReader ?? createNotebookSourceReader(config.DIR_BASE)

  const opFile = (operationId: string) => path.join(stateDir, 'automation-ops', `${hash(operationId)}.json`)
  const readOp = async (operationId: string): Promise<OperationReceipt | null> => {
    const raw = await readJson(opFile(operationId))
    if (!raw || typeof raw !== 'object') return null
    return raw as OperationReceipt
  }
  const writeOp = (operationId: string, receipt: OperationReceipt) => writeJson(opFile(operationId), receipt)

  const getCommandParams = async (run: string): Promise<Record<string, CommandParamSpec> | undefined> => {
    try {
      const command = await service().get(run)
      return command.description.params as Record<string, CommandParamSpec> | undefined
    } catch {
      return undefined
    }
  }

  const validateCharter = async (name: string, contents: string, revising: boolean) => {
    const [{ byName }, manifest] = await Promise.all([load(), getManifest()])
    return validateAutomationCharter(name, contents, {
      commands: automationCommands(manifest),
      existingNames: new Set(byName.keys()),
      revising,
      getCommandParams,
    })
  }

  const existingSummaries = async (): Promise<ExistingAutomationSummary[]> => {
    const { byName } = await load()
    const rows: ExistingAutomationSummary[] = []
    for (const [name, entry] of byName) {
      try {
        const automation = Automation.fromMarkdown(await readTextFile(entry.path), name)
        rows.push({
          name,
          run: automation.run,
          commands: automation.commands,
          trigger: describeTrigger(automation.trigger),
          frame: frameOf(automation.trigger),
          state: automation.status,
          brief: automation.brief,
        })
      } catch {
        // Unreadable charters are surfaced separately on the status report.
      }
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name))
  }

  return {
    commands: async () => automationCommands(await getManifest()),

    configuration: async (name) => {
      const { byName } = await load()
      const entry = byName.get(name)
      return entry ? setupFromCharter(name, await readTextFile(entry.path)) : null
    },

    preview: async (setup) => {
      const [{ byName }, manifest] = await Promise.all([load(), getManifest()])
      const commands = automationCommands(manifest)
      const entry = setup.revise ? byName.get(setup.revise) : undefined
      const draft = configureAutomation(setup, {
        commands,
        existingNames: new Set(byName.keys()),
        today: PlainDate.today(),
        current: entry ? { name: setup.revise!, contents: await readTextFile(entry.path) } : undefined,
      })
      const checked = await validateAutomationCharter(draft.name, draft.contents, {
        commands,
        existingNames: new Set(byName.keys()),
        revising: Boolean(setup.revise),
        getCommandParams,
      })
      if (!checked.ok) throw new Error(checked.message)
      return draft
    },

    setup: async (input, signal) => {
      const ctx = CommandContext.server(config, env)
      return runAutomationSetup(
        input,
        {
          today: PlainDate.today(),
          nowTime: ctx.systemNow.time,
          commands: async () => automationCommands(await getManifest()),
          getCommandParams,
          existingAutomations: existingSummaries,
          connections: hostOptions?.connections,
          readCharter: async (name) => {
            const { byName } = await load()
            const entry = byName.get(name)
            return entry ? readTextFile(entry.path) : null
          },
        },
        signal,
      )
    },

    drafts,

    trial: async (input, signal) => {
      const ctx = CommandContext.server(config, env)
      return runAutomationTrial(
        input,
        {
          notebookRoot: config.DIR_BASE,
          now: ctx.systemNow.normalize().plainDateTime,
          commands: async () => automationCommands(await getManifest()),
          existingNames: async () => new Set((await load()).byName.keys()),
          getCommandParams,
          sourceReader,
          deliveryLedger,
          model: hostOptions?.trialModel,
          estimateCostUsd: hostOptions?.estimateCostUsd,
        },
        signal,
      )
    },

    status: async (): Promise<AutomationsReport> => {
      const result = await service().run('automations:status', { verbose: false })
      if (result.status !== 'success' || !result.data) {
        throw new Error(result.message ?? 'automations:status failed')
      }
      return { ...result.data, dir: config.DIR_AUTOMATIONS }
    },

    readCharter: async (name) => {
      const { byName } = await load()
      const entry = byName.get(name)
      return entry ? readTextFile(entry.path) : null
    },

    setStatus: (name, status) =>
      write(async (): Promise<boolean> => {
        const { byName } = await load()
        const entry = byName.get(name)
        if (!entry) return false

        const updated = setAutomationStatus(await readTextFile(entry.path), status)
        // Through a temporary file, as the state store writes: the charter is
        // the person's file, and a torn write would lose their words.
        const temp = `${entry.path}.tmp`
        await outputFile(temp, updated)
        await rename(temp, entry.path)
        return true
      }),

    runNow: async (name, expectedRevision): Promise<RunNowReport | null> => {
      // For a single-command control, invoke the reviewed snapshot. A later edit must
      // never turn a Heartbeat check into a run of unrelated commands.
      if (expectedRevision) {
        const entry = (await load()).byName.get(name)
        if (!entry) return null
        const contents = await readTextFile(entry.path)
        if (hash(contents) !== expectedRevision) return null
        const automation = Automation.fromMarkdown(contents, name)
        if (automation.commands.length !== 1) return null
        const { run, args } = automation.commands[0]!
        const context = CommandContext.server(config, env)
        const now = resolveNow(automation.trigger, context.systemNow)
        return commandOutcome(
          await invokeAutomation(new CommandService(context), run, args, { name, manual: true, now }),
        )
      }
      const result = await service().run('automations:run', { name, stamp: false })
      // A run that failed still reports — fail-with-data is the command saying
      // "I ran it and it broke", while fail-without-data means no such charter.
      if (!result.data) return null
      const { outcome, message } = result.data
      return message === undefined ? { outcome } : { outcome, message }
    },

    draft: async (request, revise): Promise<DraftReport> => {
      const result = await service().run('automations:draft', { request, revise, json: false })
      if (result.status !== 'success' || !result.data) {
        throw new Error(result.message ?? 'automations:draft failed')
      }
      return result.data
    },

    create: (name, contents, operationId) =>
      write(async (): Promise<CreateOutcome> => {
        const contentsHash = hash(contents)
        if (operationId) {
          const prev = await readOp(operationId)
          if (prev && prev.kind === 'create' && prev.name === name && prev.contentsHash === contentsHash) {
            return { kind: 'created' }
          }
        }

        const { byName, errors } = await load()
        const fileCheck = byName.has(name) || errors.some((error) => path.basename(error.path, '.md') === name)
        if (fileCheck) return { kind: 'exists' }

        const checked = await validateCharter(name, contents, false)
        if (!checked.ok) return { kind: 'invalid', message: checked.message }

        const file = path.join(
          checked.automation.run === 'workstreams:scan' ? managedDir : config.DIR_AUTOMATIONS,
          `${name}.md`,
        )
        if (await exists(file)) return { kind: 'exists' }

        const temp = `${file}.tmp`
        await outputFile(temp, contents)
        await rename(temp, file)
        if (operationId) {
          await writeOp(operationId, { kind: 'create', name, contentsHash, at: instantNow() })
        }
        return { kind: 'created' }
      }),

    save: (name, contents, operationId, expectedRevision) =>
      write(async (): Promise<SaveOutcome> => {
        const contentsHash = hash(contents)
        if (operationId) {
          const prev = await readOp(operationId)
          if (prev && prev.kind === 'save' && prev.name === name && prev.contentsHash === contentsHash) {
            return { kind: 'saved' }
          }
        }

        const { byName } = await load()
        const entry = byName.get(name)
        if (!entry) return { kind: 'missing' }
        if (expectedRevision && hash(await readTextFile(entry.path)) !== expectedRevision)
          return {
            kind: 'invalid',
            message: 'This automation changed. Reload it and review the current settings before saving.',
          }

        const checked = await validateCharter(name, contents, true)
        if (!checked.ok) return { kind: 'invalid', message: checked.message }

        const temp = `${entry.path}.tmp`
        await outputFile(temp, contents)
        await rename(temp, entry.path)
        if (operationId) {
          await writeOp(operationId, { kind: 'save', name, contentsHash, at: instantNow() })
        }
        return { kind: 'saved' }
      }),
  }
}
