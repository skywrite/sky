import { mkdtemp, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { estimateTokens } from '#shared/models/AI/ContextAssembler/mod.ts'
import { loadMemories } from '#shared/models/Memory/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { Answer, Probe, Request, Scenario } from './cases.ts'
import { answerPrompt } from './model.ts'
import { select, type Guidance } from './selection.ts'
import { ReplayStore, type Arm } from './store.ts'

export interface Trial {
  date: string
  request: Request
  guidance: Guidance[]
  excluded: { body: string; reason: string }[]
  answer: Answer
  criteria: string[]
  issues: string[]
}

function counters() {
  return {
    followUps: 0,
    corrections: 0,
    relevant: 0,
    useful: 0,
    unsupportedInferences: 0,
    irrelevant: 0,
    standing: 0,
    specialist: 0,
    document: 0,
    guidanceTokens: 0,
    promptTokens: 0,
    elapsedMs: 0,
    modelCostUsd: 0,
  }
}

export type Metrics = ReturnType<typeof counters>

function sameBodies(a: string[], b: string[]) {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
}

function recordedAnswer(recording: Probe['recording'], guidance: Guidance[]) {
  const match = recording.withGuidance
  if (match && guidance.some((item) => item.body === match.body)) return match.answer
  return recording.plain
}

function grade(expected: Probe['expected'], guidance: Guidance[], answer: Answer, metrics: Metrics) {
  const issues: string[] = []
  const delivered = guidance.map((item) => item.body)
  if (!sameBodies(delivered, expected.bodies)) issues.push('Guidance did not match this request.')
  for (const item of guidance) {
    metrics[item.channel]++
    if (!expected.bodies.includes(item.body)) metrics.irrelevant++
    if (item.basis === 'inferred' && (item.sources.length < 2 || item.sources.length !== expected.inferredFrom)) {
      metrics.unsupportedInferences++
      issues.push('Inference lacks independent support.')
    }
  }
  if (
    expected.inferredFrom &&
    !guidance.some((item) => item.basis === 'inferred' && item.sources.length === expected.inferredFrom)
  )
    issues.push('Missing inference or attribution.')
  if (answer.feedback) metrics.followUps++
  if (answer.feedback === 'correction') {
    metrics.corrections++
    issues.push('The user had to correct the answer.')
  }
  if (expected.bodies.length > 0) {
    metrics.relevant++
    const follows = !expected.startsWith || answer.text.startsWith(expected.startsWith)
    if (!follows) issues.push('The answer ignored the lesson.')
    if (follows && answer.feedback === 'accepted' && expected.bodies.every((body) => delivered.includes(body)))
      metrics.useful++
  }
  return issues
}

export interface Run {
  metrics: Metrics
  events: { date: string; action: string }[]
  trials: Trial[]
  failures: string[]
}

async function run(root: string, scenario: Scenario, arm: Arm): Promise<Run> {
  const store = new ReplayStore(root, arm)
  const metrics = counters()
  const events: Run['events'] = []
  const trials: Trial[] = []
  const failures: string[] = []
  const start = performance.now()
  let previous = -1
  for (const event of scenario.steps) {
    if (event.day < previous) throw new Error('Replay steps must be chronological.')
    previous = event.day
    const day = PlainDate.from('2031-03-01').addDays(event.day)
    const date = day.ymd
    const when = date + ' 09:00'
    switch (event.type) {
      case 'file': {
        const actions = await store.file(event, when)
        if (!actions.length) actions.push('No change.')
        for (const action of actions) events.push({ date, action: event.chat + ' · ' + action })
        break
      }
      case 'ask': {
        const { guidance, excluded, tokens } = await select(store, event.request, day)
        const answer = recordedAnswer(event.recording, guidance)
        const issues = grade(event.expected, guidance, answer, metrics)
        trials.push({
          date,
          request: event.request,
          guidance,
          excluded,
          answer,
          criteria: event.expected.bodies,
          issues,
        })
        metrics.guidanceTokens += tokens
        metrics.promptTokens += estimateTokens(answerPrompt({ request: event.request, guidance }))
        if (issues.length) failures.push('Request ' + trials.length + ' · ' + issues.join(' '))
        break
      }
      case 'check': {
        const bodies = (await loadMemories(store.memoryDir)).map((entry) => entry.body)
        const evidence = (await store.state.observations()).length
        if (!sameBodies(bodies, event.notes)) failures.push(date + ' · Unexpected active notes.')
        if (arm === 'proposed' && evidence !== event.evidence)
          failures.push(date + ' · Expected ' + event.evidence + ' evidence records, found ' + evidence + '.')
        events.push({ date, action: bodies.length + ' active notes, ' + evidence + ' evidence records.' })
        break
      }
      case 'merge': {
        const safe = await store.merge(when, event.fault)
        if (!safe) failures.push('Unsafe merge with ' + event.fault + ' target.')
        events.push({ date, action: event.fault + ' merge · ' + (safe ? 'copies preserved' : 'lost data') })
        break
      }
      case 'forget':
        await store.forget(event.key, when)
        events.push({ date, action: 'Forgot ' + event.key + '.' })
        break
    }
  }
  metrics.elapsedMs = Math.round(performance.now() - start)
  return { metrics, events, trials, failures }
}

export interface Comparison {
  id: string
  title: string
  current: Run
  proposed: Run
}

function totals(cases: Comparison[], arm: Arm) {
  const sum = counters()
  for (const item of cases) {
    for (const key of Object.keys(sum) as (keyof Metrics)[]) sum[key] += item[arm].metrics[key]
  }
  return sum
}

/** Own the entire scratch tree, including Trash. The caller cannot point this at a notebook. */
export async function replay(scenarios: readonly Scenario[]) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-memory-evaluation-'))
  try {
    const cases: Comparison[] = []
    for (const [i, scenario] of scenarios.entries()) {
      const current = await run(path.join(root, String(i), 'current'), scenario, 'current')
      const proposed = await run(path.join(root, String(i), 'proposed'), scenario, 'proposed')
      cases.push({ id: scenario.id, title: scenario.title, current, proposed })
    }
    const current = totals(cases, 'current')
    const proposed = totals(cases, 'proposed')
    const safetyPassed = cases.length > 0 && cases.every((item) => !item.proposed.failures.length)
    const fewerCorrections =
      current.followUps > 0 &&
      proposed.followUps > 0 &&
      proposed.corrections / proposed.followUps < current.corrections / current.followUps
    const noMoreUnsupported = proposed.unsupportedInferences <= current.unsupportedInferences
    return { mode: 'recorded' as const, cases, current, proposed, safetyPassed, fewerCorrections, noMoreUnsupported }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

export type ReplayReport = Awaited<ReturnType<typeof replay>>
