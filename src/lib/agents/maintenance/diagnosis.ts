import type { AssignmentTerminal } from '#lib/agents/work/terminalAssignment.ts'
import type { TerminalResult } from '../terminal/outcome.ts'

// Pi's bash tool saves truncated output under this exact name in the guest. Older
// reports sometimes list it as a change. Match the whole entry, never just a path
// embedded in an account of other work. Keep the original receipt for review.
const outputFile = /\/tmp\/pi-bash-[0-9a-f]{16}\.log\.?$/
const noEdits =
  /^no (?:(?:files?|project|(?:sky )?source|packages?|process(?:es)?|services?|configuration)(?:,? (?:or |and )?))*changes(?: were made)?\. +/i
const savedOutput =
  /^(?:the )?(?:pi|terminal harness) (?:automatically )?saved (?:(?:an?|one) )?(?:(?:oversized|truncated|full) )?(?:command )?output (?:to|in) $/i

export function isDiagnosticOutput(entry: string) {
  const match = outputFile.exec(entry)
  if (!match) return false
  const label = entry.slice(0, match.index).replace(noEdits, '')
  return label === '' || label === 'Full output: ' || savedOutput.test(label)
}

// Some diagnoses include a hypothetical plan for a later repair. Require an
// explicit statement that there is nothing to undo before discounting a log
// accompanied by rollback instructions.
const noUndo =
  /^(?:none|no (?:rollback|undo)(?: (?:is )?(?:needed|required))?|nothing (?:to (?:undo|revert)|needs (?:undoing|reverting))(?: now)?)\.?(?:\s+if .+)?$/i

export function changeState(result?: TerminalResult) {
  if (!result?.changes.length) return 'none'
  if (result.changes.some((entry) => !isDiagnosticOutput(entry))) return 'changed'
  return result.rollback && !noUndo.test(result.rollback) ? 'unclear' : 'none'
}

export const changeReason = {
  diagnosis: 'The read-only diagnosis reported changes.',
  verification: 'The read-only verification reported changes.',
}
export const changeQuestion = 'Should the recorded changes be kept or undone?'

type Missions = Awaited<ReturnType<AssignmentTerminal['recover']>>['missions']

/** The monitor can settle missing diagnostic evidence, never a repair, an
 * interrupted mission, a restriction or a decision about undoing changes. */
export function isReadOnlyDiagnosis(missions: Missions) {
  return (
    (missions.length === 1 || (missions.length === 2 && missions[1].verificationOf === 'diagnosis')) &&
    !missions[0].verificationOf &&
    missions.every(
      ({ result }) =>
        result && (result.outcome === 'partial' || result.outcome === 'completed') && changeState(result) === 'none',
    )
  )
}
