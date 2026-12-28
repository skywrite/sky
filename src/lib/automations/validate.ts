import { retiredProjectCommand } from '#shared/models/Automation/loadAutomationDir.ts'
import Automation from '#shared/models/Automation/mod.ts'
import { argumentKey, type AutomationCapabilityGap, type AutomationCommand } from './setupTypes.ts'
import { AI_TASK_COMMAND, validateAiTaskArgs } from './sources.ts'

/** kebab-case charter identity, so file names and URLs never need quoting */
export const AUTOMATION_NAME_RE = /^[a-z0-9][a-z0-9-]*$/

export interface CommandParamSpec {
  optional?: boolean
  default?: unknown
  type?: string
}

export interface CharterValidationContext {
  commands: readonly AutomationCommand[]
  existingNames: ReadonlySet<string>
  revising: boolean
  /** Checks required parameters against the live command implementation when available. */
  getCommandParams?: (run: string) => Promise<Record<string, CommandParamSpec> | undefined>
  /** Setup-only sources that must never leak into ongoing scheduled run sources. */
  setupOnlySources?: readonly string[]
}

export type CharterValidationResult =
  | { ok: true; automation: Automation }
  | { ok: false; message: string; gaps: AutomationCapabilityGap[] }

/** Check argument names and value types against one command's manifest flags. */
export function checkedCommandArgs(command: AutomationCommand, args: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(args)) {
    const flag = command.flags.find((candidate) => argumentKey(candidate.name) === argumentKey(key))
    if (!flag) throw new Error(`${command.name} has no argument named ${key}.`)
    const valid =
      flag.type === 'bool'
        ? typeof value === 'boolean'
        : flag.type === 'number'
          ? typeof value === 'number' && Number.isFinite(value)
          : flag.type === 'stringOrBool'
            ? typeof value === 'string' || typeof value === 'boolean'
            : flag.type === 'stringArray'
              ? typeof value === 'string' || (Array.isArray(value) && value.every((entry) => typeof entry === 'string'))
              : typeof value === 'string'
    if (!valid) throw new Error(`${command.name}: ${key} needs a ${flag.type} value.`)
    normalized[argumentKey(flag.name)] = value
  }
  return normalized
}

function hasProvidedArg(args: Record<string, unknown>, paramName: string): boolean {
  const target = argumentKey(paramName)
  return Object.entries(args).some(([key, value]) => value !== undefined && argumentKey(key) === target)
}

/**
 * Single validation gate shared by preview, conversational setup, creation, and edits.
 * Enforces name rules, charter grammar, unknown-key checks, command existence, argument
 * types, and required command arguments identically on every path.
 */
export async function validateAutomationCharter(
  name: string,
  contents: string,
  context: CharterValidationContext,
): Promise<CharterValidationResult> {
  if (!AUTOMATION_NAME_RE.test(name)) {
    const message = `name "${name}" is not kebab-case (letters, digits, dashes)`
    return { ok: false, message, gaps: [{ kind: 'permission', summary: 'Invalid automation name', detail: message }] }
  }
  if (!context.revising && context.existingNames.has(name)) {
    const message = `a charter named "${name}" already exists`
    return { ok: false, message, gaps: [{ kind: 'permission', summary: 'Name already in use', detail: message }] }
  }

  let automation: Automation
  try {
    automation = Automation.fromMarkdown(contents, name)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const unsupported = /trigger|at:|every:|tz:|until:/i.test(message)
    return {
      ok: false,
      message,
      gaps: [
        {
          kind: unsupported ? 'unsupported-schedule' : 'permission',
          summary: unsupported ? 'Schedule is not supported' : 'Charter format is invalid',
          detail: message,
        },
      ],
    }
  }

  if (automation.unknownKeys.length) {
    const message = `frontmatter keys nothing reads: ${automation.unknownKeys.join(', ')}`
    return {
      ok: false,
      message,
      gaps: [{ kind: 'permission', summary: 'Unsupported frontmatter keys', detail: message }],
    }
  }

  const byName = new Map(context.commands.map((command) => [command.name, command]))
  const gaps: AutomationCapabilityGap[] = []

  for (const step of automation.commands) {
    const command = retiredProjectCommand(step.run) ? undefined : byName.get(step.run)
    if (!command) {
      const message = `run: ${step.run} is not a command in the catalog`
      gaps.push({
        kind: 'missing-command',
        summary: `Command "${step.run}" is not installed`,
        detail: message,
        command: step.run,
      })
      continue
    }

    try {
      checkedCommandArgs(command, step.args)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      gaps.push({
        kind: 'missing-argument',
        summary: `Invalid argument for ${step.run}`,
        detail: message,
        command: step.run,
      })
      continue
    }

    if (step.run === AI_TASK_COMMAND) {
      const checkedPolicy = validateAiTaskArgs(step.args, name, { setupOnlySources: context.setupOnlySources })
      if (!checkedPolicy.ok) {
        gaps.push(...checkedPolicy.gaps)
      }
    }

    if (context.getCommandParams) {
      const params = await context.getCommandParams(step.run)
      if (params) {
        for (const [paramName, param] of Object.entries(params)) {
          if (!param.optional && param.default === undefined && !hasProvidedArg(step.args, paramName)) {
            const message = `${step.run} needs an argument: ${paramName}.`
            gaps.push({
              kind: 'missing-argument',
              summary: `${step.run} requires "${paramName}"`,
              detail: message,
              command: step.run,
            })
          }
        }
      }
    }
  }

  if (gaps.length > 0) {
    return { ok: false, message: gaps[0]!.detail, gaps }
  }

  return { ok: true, automation }
}
