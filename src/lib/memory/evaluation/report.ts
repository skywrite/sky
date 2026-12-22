import type { HistoryReport } from './history.ts'
import type { ModelReport, Preview } from './model.ts'
import type { Metrics, ReplayReport } from './replay.ts'
import { guidanceText } from './selection.ts'

function values(m: Metrics) {
  return [
    m.corrections + '/' + m.followUps,
    m.useful + '/' + m.relevant,
    m.unsupportedInferences,
    m.irrelevant,
    m.standing,
    m.document,
    m.specialist,
    m.guidanceTokens,
    m.promptTokens,
    m.elapsedMs + ' ms',
  ]
}

export function recordedSummary(report: ReplayReport, details: boolean) {
  const lines = [
    'Offline memory comparison · scripted answers and feedback · $0 in model calls',
    '',
    '                                     Current   Proposed',
  ]
  const labels = [
    'Repeated corrections / follow-ups',
    'Useful lessons / relevant requests',
    'Unsupported inferences',
    'Irrelevant inclusions',
    'Standing guidance',
    'Chat documents',
    'Specialist guidance',
    'Estimated guidance tokens',
    'Estimated full prompt tokens',
    'Local replay time',
  ]
  const current = values(report.current)
  const proposed = values(report.proposed)
  labels.forEach((label, i) =>
    lines.push(label.padEnd(35) + String(current[i]).padStart(9) + String(proposed[i]).padStart(11)),
  )
  lines.push('', 'Proposed behavior')
  for (const item of report.cases) {
    lines.push((item.proposed.failures.length ? 'FAIL  ' : 'PASS  ') + item.id + ' · ' + item.title)
    for (const failure of item.proposed.failures) lines.push('      ' + failure)
    if (!details) continue
    for (const arm of ['current', 'proposed'] as const) {
      for (const event of item[arm].events) lines.push('  ' + arm + ' · ' + event.date + ' · ' + event.action)
    }
    item.current.trials.forEach((trial, i) => {
      lines.push('  ' + (i + 1) + '. ' + trial.date + ' · ' + trial.request.purpose + ' · ' + trial.request.prompt)
      for (const arm of ['current', 'proposed'] as const) {
        const t = item[arm].trials[i]
        lines.push('    ' + arm + ' · ' + t.answer.text + ' (' + t.answer.feedback + ')')
        for (const g of t.guidance)
          lines.push(
            '      ' + g.channel + ' ' + guidanceText(g) + (g.sources.length ? ' [' + g.sources.join(', ') + ']' : ''),
          )
        for (const skipped of t.excluded) lines.push('      Withheld · ' + skipped.reason + ' · ' + skipped.body)
      }
    })
  }
  return lines.join('\n')
}

export function historySummary(r: HistoryReport) {
  const lines = [
    'Local saved chats · ' + r.from + ' through ' + r.through + ' · limit ' + r.limit + ' · no model calls',
    r.chats +
      ' chats read · ' +
      r.skipped +
      ' skipped · ' +
      r.withLogs +
      ' with logs · ' +
      r.withoutLogs +
      ' without logs',
    r.userTurns + ' user turns · ' + r.undated + ' undated · ' + r.clipped + ' clipped or omitted',
    r.initial + ' initial memory documents · ' + r.addition + ' added later · ~' + r.documentTokens + ' tokens',
    r.applied + ' applied memory operations · ' + r.skippedOps + ' skipped',
    'Logs measure document exposure. Standing guidance, specialist prompts and usefulness are unknown.',
    '',
    'Repeated English instructions in dated user turns · exact wording, once per chat',
    'Prior chats    Distinct phrases    Subsequent repeats',
    '                Packed / Full        Packed / Full',
  ]
  for (const [i, row] of r.full.entries()) {
    lines.push(
      String(row.chats).padEnd(15) +
        (r.packed[i].distinctPhrases + ' / ' + row.distinctPhrases).padEnd(20) +
        r.packed[i].subsequentRepeats +
        ' / ' +
        row.subsequentRepeats,
    )
  }
  if (!r.chats) lines.push('No readable saved chats in this sample. Try a different date range.')
  if (r.limited) lines.push('Stopped at the chat limit. Narrow the window or raise --limit to inspect more.')
  return lines.join('\n')
}

export function previewSummary(p: Preview) {
  return [
    'Synthetic model comparison · ' + p.cases.join(', ') + ' · ' + p.provider + ' / ' + p.model,
    p.pairs +
      ' answer pairs · ' +
      p.calls +
      ' calls including blind reviews · ~' +
      p.estimatedInput +
      ' input tokens · up to ' +
      p.maxOutput +
      ' output tokens',
    'Estimated cost $' + p.estimatedUsd.toFixed(4) + ' at the supplied rates. Actual provider charges may vary.',
  ].join('\n')
}

export function modelSummary(r: ModelReport, details: boolean) {
  const lines = [
    'Blind reviews · ' +
      r.wins.current +
      ' current wins · ' +
      r.wins.proposed +
      ' proposed wins · ' +
      r.wins.tie +
      ' ties · ~$' +
      r.costUsd.toFixed(4),
  ]
  if (details) {
    for (const item of r.comparisons) {
      lines.push(
        item.id + ' #' + item.request + ' · ' + item.winner + ' · A was ' + item.first,
        '  Current · ' + item.current.text,
        '  Proposed · ' + item.proposed.text,
        '  Review · ' + item.review.text,
      )
    }
  }
  return lines.join('\n')
}
