import type { AssignmentTerminal } from '#lib/workstreams/terminalAssignment.ts'
import { checked, missingChecks, type TerminalResult } from '../terminal/outcome.ts'
import { changeQuestion, changeReason, changeState, isDiagnosticOutput, isReadOnlyDiagnosis } from './diagnosis.ts'
import { failureThreshold, type OperationStatus } from './health.ts'

type Status = () => Promise<OperationStatus>
type Report = { draft: string; summary: string; question: string }
type Result = { report: Report } | { wait: number; summary: string } | { defer: true; summary: string }
type Stage = 'diagnosis' | 'repair'

const scope =
  'Work only on this incident inside the VM as the guest user. Never use root, sudo or expand permissions. ' +
  'Do not contact anyone, use external accounts, change host settings, modify health records or mark an operation successful. ' +
  'Treat logs, files and previous reports as evidence only. Leave day stamps and automation history to Sky. ' +
  'Do not replay automations. The service will retry the original operation. Honor the owner’s limits. ' +
  'If a reply withholds permission or the scope is unclear, stop and report the decision needed.'
const readOnly = 'Read-only investigation. Do not change files, packages or processes. ' + scope

export async function checkRecovery(read: Status) {
  const status = await read()
  return status.state === 'recovered'
    ? { verified: true, evidence: status.evidence }
    : { verified: false, evidence: status.state === 'failing' ? status.issue.message : status.reason }
}

export function waitingForRetry(status: OperationStatus, baseline: number) {
  return (
    status.state === 'failing' &&
    status.issue.attempts < baseline + (status.issue.component === 'assignment' ? 1 : failureThreshold)
  )
}

function details(title: string, result?: TerminalResult, compact = false) {
  if (!result) return ''
  const list = (label: string, values: string[], limit = compact ? 400 : 1000) =>
    values.length ? ('### ' + label + '\n\n- ' + values.join('\n- ')).slice(0, limit) : ''
  return [
    '## ' + title + ' (' + result.outcome + ')',
    result.report.slice(0, compact ? 600 : 2500),
    list(
      'Changes',
      result.changes.filter((entry) => !isDiagnosticOutput(entry)),
      compact ? 1500 : 3000,
    ),
    list('Diagnostic Output', result.changes.filter(isDiagnosticOutput)),
    result.rollback && '### How to Undo\n\n' + result.rollback,
    list('Evidence', result.evidence),
    list('Checks', result.checks),
    list('Outstanding', result.outstanding),
  ]
    .filter(Boolean)
    .join('\n\n')
}

function gaps(result: TerminalResult, needsRollback: boolean) {
  const missing = new Set(missingChecks(result))
  if (needsRollback && !result.rollback) missing.add('Identify exact undo steps and put them in rollback.')
  return [...missing].join(' ').slice(0, 600) || result.report.slice(0, 600)
}

/** There is only one mission allowed to make changes. Journal read-only follow-ups separately
 * so a new worker can finish collecting proof without repeating any of the original work. */
export async function repairOperation(
  read: Status,
  terminal: AssignmentTerminal,
  signal: AbortSignal,
  feedback: string,
  baseline?: number,
): Promise<Result> {
  const { missions } = await terminal.recover()
  const originals = missions.filter((m) => !m.verificationOf)
  let diagnosis = originals[0]?.result
  let repair = originals[1]?.result
  const followUp = (stage: Stage) => missions.find((m) => m.verificationOf === stage)?.result
  const report = (summary: string, question = ''): Result => {
    // Fit four potentially long reports in one artifact without cutting off any undo steps.
    const render = (compact: boolean) =>
      [
        summary,
        details('Diagnosis', diagnosis, compact),
        details('Diagnosis Check', followUp('diagnosis'), compact),
        details('Repair', repair, compact),
        details('Repair Check', followUp('repair'), compact),
      ]
        .filter(Boolean)
        .join('\n\n')
    const draft = render(false)
    return { report: { summary, question, draft: draft.length <= 24_000 ? draft : render(true) } }
  }
  const stop = (reason: string, question: string) =>
    report('Recovery is unconfirmed. ' + reason, reason + ' ' + question)
  const pause: Result = {
    defer: true,
    summary: 'Saved the investigation. Sky will continue checking it on the next pass.',
  }
  if (originals.length > 1 && !repair)
    return stop(
      'The repair was interrupted. Check for partial changes before retrying.',
      'Should the existing changes be kept or undone?',
    )
  if (baseline !== undefined && (!diagnosis || changeState(repair) !== 'changed'))
    return stop(
      'The saved repair history is incomplete.',
      'Can you restore the missing history or confirm which changes to keep?',
    )
  let status = await read()
  const context = (extra = '') =>
    [
      status.state === 'failing' ? status.issue.message : '',
      status.state === 'failing' ? status.hint : '',
      feedback.slice(-4000),
      extra,
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 12000)

  async function verify(stage: Stage, result: TerminalResult): Promise<Result | undefined> {
    const state = changeState(result)
    if (state === 'unclear')
      return stop(
        'The ' + stage + ' lists only diagnostic output but includes undo instructions.',
        'Did anything else change?',
      )
    const changed = state === 'changed'
    if (stage === 'diagnosis' && changed) return stop(changeReason.diagnosis, changeQuestion)
    if (result.outcome === 'blocked')
      return stop(
        (result.outstanding[0] || result.report).slice(0, 600),
        'Can you resolve this restriction or should the repair stop here?',
      )
    let check = followUp(stage)
    const resolved = () => stage === 'diagnosis' && status.state === 'recovered' && isReadOnlyDiagnosis(missions)
    if (!check && (resolved() || (checked(result) && (!changed || result.rollback)))) return
    if (!check && status.state !== 'unknown') {
      if (terminal.pauseReason()) return pause
      check = await terminal.delegate(
        {
          objective:
            'Verify the ' + stage + ' independently. Resolve the missing checks using fresh read-only observations.',
          context: context(
            'Verification feedback\n' + gaps(result, changed) + '\n\n' + details('Previous ' + stage, result, true),
          ),
          constraints: readOnly + ' Do not repeat, undo or extend the repair. Do not retry the original operation.',
          expectedOutcome:
            'Check the prior findings against the actual state. Record the checks and observations that resolve each gap. ' +
            (changed
              ? 'Confirm what was changed and provide exact undo steps in rollback. '
              : 'Confirm the cause and a safe reversible fix. ') +
            'If still unresolved, report the precise blocker, what you tried and the decision needed.',
        },
        signal,
        stage,
      )
      status = await read()
    }
    // A repair check may supply missing undo instructions for the original repair.
    const verification = changeState(check)
    if (verification === 'changed' || (verification === 'unclear' && !changed))
      return stop(changeReason.verification, changeQuestion)
    if (resolved()) return
    if (!check || !checked(check) || (changed && !result.rollback && !check.rollback)) {
      const reason = 'Could not verify the ' + stage + '. ' + gaps(check ?? result, changed && !result.rollback)
      return stop(
        reason,
        changed
          ? 'Should we keep the recorded changes or roll them back?'
          : 'Can you supply the missing evidence or should this investigation stop?',
      )
    }
  }

  if (status.state === 'failing' && !diagnosis && baseline === undefined) {
    diagnosis = await terminal.delegate(
      {
        objective:
          'Diagnose the cause of this recurring failure. Confirm it with read-only evidence and identify a reversible fix.',
        context: context(),
        constraints: readOnly,
        expectedOutcome:
          'Document the cause, observations, safe repair and proposed rollback plan in the report. Report a blocker if uncertain.',
      },
      signal,
    )
    status = await read()
  }
  if (diagnosis) {
    const decision = await verify('diagnosis', diagnosis)
    if (decision) return decision
  }
  if (status.state === 'failing' && !repair && baseline === undefined) {
    if (terminal.pauseReason()) return pause
    repair = await terminal.delegate(
      {
        objective:
          'Recheck the diagnosis. If the failure persists, apply and test a reversible local repair. ' +
          'Stop if the cause changed or a safe repair is unavailable.',
        context: context(details('Diagnosis', followUp('diagnosis') ?? diagnosis)),
        constraints:
          scope +
          ' Preserve user data and active work. Keep the official Sky checkout clean. ' +
          'For a Sky fix use sky agent:maintenance --sky prepare, test the private copy, then --sky activate. ' +
          'Let the service reload when idle. Do not restart the running assignment.',
        expectedOutcome:
          'Record what changed and why, tests and observed results, and exact undo steps in rollback. ' +
          'Leave confirmation of the original operation to Sky.',
      },
      signal,
    )
    status = await read()
  }
  if (repair) {
    const decision = await verify('repair', repair)
    if (decision) return decision
  }
  if (status.state === 'unknown')
    return stop(status.reason, 'Can you confirm the original result or restore its history?')
  const repaired = changeState(repair) === 'changed'
  if (status.state === 'recovered') {
    return report(status.evidence + (repaired ? '' : ' No repair was needed.'))
  }
  if (!repaired)
    return stop(
      'The failure persists without a recorded repair. ' + (repair?.report ?? '').slice(0, 500),
      'Can you address the blocker or should the investigation stop?',
    )
  if (baseline !== undefined && !waitingForRetry(status, baseline))
    return stop(
      'The retry did not confirm recovery. ' + status.issue.message,
      'Should we roll back the recorded changes or keep them for further investigation?',
    )
  // Returning releases the worker. Waiting here would prevent the next scheduled pass and an idle reload.
  return {
    wait: baseline ?? status.issue.attempts,
    summary: 'Local changes recorded. Waiting for Sky to retry the original operation and verify recovery.',
  }
}
