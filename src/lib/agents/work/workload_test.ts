import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import * as config from '#config'
import { appWakeFile, pendingAppWakes, type UpgradeWake } from '#lib/agents/appWake.ts'
import { runHeartbeat } from '#lib/agents/autonomy.ts'
import { receivedIndex } from '#lib/agents/collectionSources.ts'
import { agentHeartbeatSetup } from '#lib/agents/heartbeat.ts'
import { migrateAgentState } from '#lib/agents/migrations.ts'
import { hash } from '#lib/jobs/files.ts'
import { planWorkstreamDay, resolveWorkstreamDayItems } from '#lib/workstreams/day.ts'
import { createWorkstreamStore } from '#lib/workstreams/runtime.ts'
import { ActivitySchema } from '#lib/workstreams/types.ts'
import { guestAssignments } from '#service/handler/agents/assignments.ts'
import type { DecisionRequest, DecisionModel } from '#shared/ai/decisions.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { runAgentAssignments } from '#test/legacyAssignments.ts'
import * as legacy from '#test/legacyWork/draft.ts'
import { runAssignment, type RunAssignmentOptions } from '#test/legacyWork/runner.ts'
import { createAssignmentRuntime } from '#test/legacyWork/runtime.ts'
import type { Candidate } from '#test/legacyWork/workloadPriority.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import * as ai from './ai.ts'
import { dailyEffortLimit, effortLimit } from './assignment.ts'
import { assignmentWorkspaceKey } from './assignmentWorkspace.ts'
import { acceptAssignment } from './handoff.ts'
import { createAssignmentHost } from './host.ts'

const today = '2026-01-12'
const first = 'Opening release'
const second = 'Friday announcement'
const third = 'Market analysis'
const question = 'Which quote can I use?'
const quote = 'We built a new library.'
const profile = 'Prepare accurate releases. Success means every claim is sourced.'

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workload-'))
  const book = path.join(root, 'book')
  const local = {
    ...config,
    DIR_SKY_LOCAL: path.join(root, 'local'),
    DIR_BASE: book,
    DIR_TIME: path.join(book, 'time'),
    DIR_USER_DATA: path.join(root, 'data'),
    DIR_STATE: path.join(root, 'data/state'),
    DIR_AUTOMATIONS: path.join(book, 'automations'),
  }
  const put = async (file: string, body: string) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, body)
  }
  const settings = path.join(local.DIR_SKY_LOCAL, 'config.jsonc')
  await put(settings, JSON.stringify({ agent: { name: 'Atlas', role: 'Press relations' } }))
  await put(path.join(book, 'me/about.md'), profile)
  await agentHeartbeatSetup(local, () => ({ name: 'Atlas', role: 'Press relations' }))()
  let date = today
  const now = () => date + ' 08:00'
  const runtime = () => {
    const run = createAssignmentRuntime(local)
    spyOn(run.store, 'today').mockImplementation(() => date)
    return run
  }
  const { store } = runtime()
  const file = () => path.join(local.DIR_TIME, dayFile(new PlainDate(date)))
  const plan = () => readFile(file(), 'utf8')
  const assign = async (title: string, due?: string, ask = false) => {
    const { id } = await acceptAssignment(
      {
        store,
        now,
        identityTime: now,
        planDay: (id, activityId, day, revision) =>
          planWorkstreamDay({ store, now, timeDir: local.DIR_TIME }, id, activityId, day, revision),
      },
      { requestId: title, title, brief: 'Prepare ' + title, due },
      ask
        ? { profile, heartbeat: 'Suggest a story.', sourceId: 'profile', askFirst: true, reason: 'Possible new story.' }
        : undefined,
    )
    return id
  }
  const requests: DecisionRequest[] = []
  const calls: string[] = []
  const plans: string[] = []
  const model = {
    ask: async (request: DecisionRequest) => {
      requests.push(request)
      const { candidates } = request.state as { candidates: Candidate[] }
      const answers = Object.fromEntries(
        Object.keys(request.questions).map((key) => {
          const name = candidates[Number(key.split('_')[1])].title
          return [key, { type: 'score', score: name === second ? 4 : name === third ? 2 : 1 }]
        }),
      )
      return { answers }
    },
  } as unknown as DecisionModel
  const execution: Pick<RunAssignmentOptions, 'verifyAction' | 'draft'> = {
    draft: async (input) => {
      calls.push(String(input.title))
      plans.push(await plan())
      if (input.title === first && !JSON.stringify(input.sharedDocuments ?? []).includes(quote))
        return { draft: 'The library is opening.', question, summary: 'Drafted the supported facts.' }
      return { draft: 'Ready for review. ' + String(input.title), question: '', summary: 'Privately prepared.' }
    },
    verifyAction: async () => ({
      satisfied: true,
      rationale: 'Verified.',
      sourceEvidence: [],
      artifactEvidence: ['Ready for review.'],
      missingInputs: [],
      requiresExternalResult: false,
    }),
  }
  const scan = async (limit?: number, decision = model) => {
    const run = runtime()
    return runAgentAssignments({
      ...run,
      ...execution,
      agentWorkload: () => ({ ...run.agentWorkload()!, model: () => decision }),
      now: now(),
      limit,
    })
  }
  return {
    local,
    store,
    assign,
    plan,
    put,
    file,
    book,
    calls,
    plans,
    requests,
    execution,
    scan,
    runtime,
    model,
    settings,
    changeDay: (ymd: string) => {
      date = ymd
    },
    evidence: async (text: string) => {
      const content = '# Opening release\n\n' + text
      const name = 'Opening.md'
      await put(path.join(book, 'library/Shared', name), content)
      await put(
        receivedIndex(local.DIR_STATE),
        JSON.stringify([
          {
            id: hash(name),
            file: name,
            title: 'Approved quote',
            fingerprint: hash(content),
            revision: hash(content),
            attachments: [],
          },
        ]),
      )
    },
    close: () => rm(root, { recursive: true, force: true }),
  }
}

test('Only the agent worker resumes accepted assignments when Heartbeat is reactivated', async () => {
  const f = await fixture()
  try {
    const projects = createWorkstreamStore(f.local)
    const project = await projects.create(
      { title: 'Atlas notes', outcome: 'Keep decisions together.' },
      today + ' 08:00',
    )
    const id = await f.assign(second)
    const host = createAssignmentHost(f.local)
    const charter = path.join(f.local.DIR_AUTOMATIONS, 'heartbeat.md')
    const active = await readFile(charter, 'utf8')
    await f.put(charter, active.replace('status: active', 'status: paused'))
    await f.scan()
    const paused = await host.store.runs(id)
    await f.put(charter, active)
    await f.scan()
    const restarted = createAssignmentHost(f.local)
    assert({
      given: 'a project and an assignment sharing the same notebook across a pause and a restart',
      should: 'preserve the project and journal one scheduled attempt for the assignment alone',
      actual: [
        'putRun' in projects || 'configureSky' in projects || 'commitRunEffect' in projects,
        paused.length,
        f.calls,
        (await restarted.store.runs(id)).map((run) => run.trigger),
        (await projects.get(project.id))?.revision === project.revision,
        (await restarted.store.runs(project.id)).length,
      ],
      expected: [false, 0, [second], ['scheduled'], true, 0],
    })
  } finally {
    await f.close()
  }
})

test('Heartbeat carries accepted work past 32 attempts when discovery fails, without a Projects schedule', async () => {
  const f = await fixture()
  const planner = spyOn(ai, 'planInitiative').mockRejectedValue(new Error('Planner unavailable'))
  try {
    const id = await f.assign(second)
    let steps = 0
    f.execution.draft = async () =>
      ++steps < 36
        ? {
            draft: '',
            question: '',
            summary: 'Checked item ' + steps,
            progress: { notes: 'Continue with item ' + (steps + 1) },
          }
        : { draft: 'Ready for review.', summary: 'Prepared.', question: '' }
    const initial = await f.scan(32)
    const prior = (await f.store.get(id))!
    const result = await runHeartbeat(f.local, today + ' 08:05', undefined, f.runtime().store, {
      wakeAgent: () => f.scan(),
    }).then(
      () => 'success',
      () => 'unavailable',
    )
    const current = (await f.store.get(id))!
    assert({
      given: '32 successful checkpoints, a fresh runtime, a planner error and no Projects automation',
      should: 'continue from the last checkpoint and reach review with the same grant',
      actual: [
        initial.reviewed,
        prior.assignment?.progress?.notes,
        result,
        planner.mock.calls.length,
        steps,
        current.activities[0].state,
        (await f.store.getGrant(id)).maxRunsPerDay,
      ],
      expected: [32, 'Continue with item 33', 'unavailable', 1, 36, 'waiting', undefined],
    })
  } finally {
    planner.mockRestore()
    await f.close()
  }
})

test('The upgrade releases a generated ceiling without losing progress or explicit limits', async () => {
  const f = await fixture()
  try {
    const id = await f.assign(first)
    const other = await f.assign(second)
    const custom = await f.assign(third)
    for (const key of [id, other, custom]) {
      const work = (await f.store.get(key))!
      await f.store.configureSky(
        key,
        {
          ...work.sky!,
          maxRunsPerDay: key === other ? 8 : 32,
          ...(key === custom && { instruction: 'Use only the approved quote.' }),
          lastSummary: dailyEffortLimit,
          error: dailyEffortLimit,
        },
        work.revision,
      )
    }
    const grant = await f.store.getGrant(id)
    for (let i = 0; i < 32; i++)
      await f.store.putRun({
        id: 'attempt-' + i,
        workstreamId: id,
        status: 'completed',
        trigger: 'scheduled',
        started: today + ' 08:00',
        sequence: i + 1,
        grantRevision: grant.revision,
        summary: 'Chapter checked',
        artifactIds: [],
      })
    await f.put(path.join(f.store.stateDir, 'agent-migrations.json'), JSON.stringify({ version: 4 }))
    const changed = await migrateAgentState(f.store)
    const again = await migrateAgentState(f.runtime().store)
    const saved = (await f.store.get(id))!
    const next = await f.store.getGrant(id)
    const run = await runAssignment({ ...f.runtime(), ...f.execution, id, now: today + ' 09:00', trigger: 'scheduled' })
    assert({
      given: 'an exhausted old handoff and two owner-configured assignments',
      should: 'clear only the generated limit, keep authority and attempt history, and resume on the same day',
      actual: [
        changed,
        again,
        saved.sky!.error,
        next.maxRunsPerDay,
        next.migratedFrom === grant.revision,
        next.actionPolicies,
        (await f.store.getGrant(other)).maxRunsPerDay,
        (await f.store.getGrant(custom)).maxRunsPerDay,
        (await f.store.runs(id)).length,
        run.status,
      ],
      expected: [1, 0, undefined, undefined, true, grant.actionPolicies, 8, 32, 33, 'completed'],
    })
  } finally {
    await f.close()
  }
})

test('An interrupted upgrade holds only the affected assignment until the next successful check', async () => {
  const f = await fixture()
  try {
    const id = await f.assign(first)
    const work = (await f.store.get(id))!
    await f.store.configureSky(id, { ...work.sky!, maxRunsPerDay: 32 }, work.revision)
    await f.assign(second)
    const version = path.join(f.store.stateDir, 'agent-migrations.json')
    await f.put(version, JSON.stringify({ version: 4 }))
    const runtime = f.runtime()
    const blocked = spyOn(runtime.store, 'configureSky').mockRejectedValueOnce(new Error('Interrupted'))
    const partial = await runAgentAssignments({ ...runtime, ...f.execution, now: today + ' 08:00' })
    blocked.mockRestore()
    const before = JSON.parse(await readFile(version, 'utf8')).version
    const held = await f.store.getGrant(id)
    const retry = await f.scan()
    assert({
      given: 'one update failed while another assignment was ready',
      should: 'finish the healthy task, retry the upgrade after restart and execute the other assignment exactly once',
      actual: [
        partial.failed,
        partial.reviewed,
        before,
        held.maxRunsPerDay,
        retry.reviewed,
        f.calls,
        (await f.store.getGrant(id)).maxRunsPerDay,
      ],
      expected: [1, 1, 4, 32, 1, [second, first], undefined],
    })
  } finally {
    await f.close()
  }
})

test('A legacy pause transfers once to existing Work and never binds new assignments', async () => {
  const f = await fixture()
  try {
    const existing = await f.assign(first)
    const work = (await f.store.get(existing))!
    await f.store.configureSky(existing, { ...work.sky!, maxRunsPerDay: 32 }, work.revision)
    await f.put(path.join(f.store.stateDir, 'agent-migrations.json'), JSON.stringify({ version: 4 }))
    f.store.legacyAssignmentsPaused = async () => true
    const fresh = await f.assign(second)
    await migrateAgentState(f.store)
    await f.scan()
    assert({
      given: 'Projects was paused before upgrading and the owner added a task before the first check',
      should: 'keep the earlier assignment paused and work on the new one independently',
      actual: [
        (await f.store.get(existing))?.state,
        (await f.store.getGrant(existing)).maxRunsPerDay,
        (await f.store.get(fresh))?.state,
        f.calls,
        await migrateAgentState(f.store),
      ],
      expected: ['paused', undefined, 'active', [second], 0],
    })
  } finally {
    await f.close()
  }
})

test('Changing an explicit agent limit applies to accepted work without rewriting its grant', async () => {
  const f = await fixture()
  try {
    const id = await f.assign(second)
    const grant = await f.store.getGrant(id)
    const settings = (runsPerDay?: number) =>
      f.put(
        f.settings,
        JSON.stringify({
          agent: { name: 'Atlas', role: 'Writer', work: { minutes: 15, missions: 2, runsPerDay } },
        }),
      )
    let calls = 0
    f.execution.draft = async () =>
      ++calls === 1
        ? { summary: 'Started.', draft: '', question: '', progress: { notes: 'Continue with section two.' } }
        : { summary: 'Finished.', draft: 'Ready for review.', question: '' }
    await settings(1)
    const first = await f.scan()
    const stopped = await runAssignment({ ...f.runtime(), ...f.execution, id, now: today + ' 09:00' })
    await settings()
    const secondPass = await f.scan()
    assert({
      given: 'the owner sets then clears a daily limit after accepting work',
      should: 'enforce it under the run lock and continue the same day with no change to authority',
      actual: [first.reviewed, stopped.summary, secondPass.reviewed, calls, (await f.store.getGrant(id)).revision],
      expected: [1, dailyEffortLimit, 1, 2, grant.revision],
    })
  } finally {
    await f.close()
  }
})

test('Upgrade advice reaches the existing app owner once without changing any holds or creating feedback', async () => {
  const f = await fixture()
  try {
    const id = await f.assign(first)
    const inputs: ai.AgentWorkContext[] = []
    const scan = (upgrade = false) => {
      const run = f.runtime()
      if (upgrade)
        run.store.upgradeWakes = async () => {
          const signals: UpgradeWake[] = []
          for (const work of await run.store.list()) {
            if (!work.assignment) continue
            const file = path.join(run.store.stateDir, work.id + '.change')
            if ((await readFile(file + '.ack', 'utf8').catch(() => '')) === 'checked') continue
            signals.push({
              file,
              token: 'checked',
              slug: 'proofs',
              workId: work.id,
              workspace: assignmentWorkspaceKey(work.id, work.assignment.requestHash),
              improvement: {
                target: 'a'.repeat(40),
                app: 'proofs',
                opportunity: 'Improve cropping.',
                evidence: 'New crop tool.',
              },
            })
          }
          return signals
        }
      return runAgentAssignments({
        ...run,
        now: today + ' 08:00',
        limit: 1,
        draft: async (context) => {
          inputs.push(context)
          return {
            draft: '',
            question: '',
            summary: 'Checked proofs.',
            progress: { notes: 'Check again later.', resumeInMinutes: 90 },
          }
        },
      })
    }
    await scan()
    const held = await f.assign(second, undefined, true)
    await scan(true)
    await scan(true)
    assert({
      given: 'an app change while its owner is between checks, a held proposal and another worker pass',
      should: 'use existing work once and keep advice separate from owner decisions',
      actual: [
        inputs.map((input) => [input.assignmentId, input.appWakes, input.newFeedback, !!input.upgradeReview]),
        (await f.store.runs(held)).length,
        (await f.store.get(held))?.assignment?.awaitingGoAhead,
      ],
      expected: [
        [
          [id, undefined, false, false],
          [id, undefined, false, true],
        ],
        0,
        true,
      ],
    })
  } finally {
    await f.close()
  }
})

test('A live app wakes only its owning assignment, including a change during the first review', async () => {
  const f = await fixture()
  try {
    const local = f.local.DIR_SKY_LOCAL
    const id = await f.assign(first)
    const inputs: ai.AgentWorkContext[] = []
    const register = async (slug: string, workId: string) => {
      const work = (await f.store.get(workId))!
      const workspace = assignmentWorkspaceKey(workId, work.assignment!.requestHash)
      const spec = { title: 'Proofs', command: ['bun', 'server.ts'], workspace, workId }
      await f.put(path.join(local, 'app-servers', slug + '.json'), JSON.stringify(spec))
      return appWakeFile(local, slug, spec)
    }
    const marker = await register('proofs', id)
    const scan = (appsOnly: boolean) =>
      runAgentAssignments({
        ...f.runtime(),
        now: today + ' 08:00',
        appsOnly,
        limit: 1,
        draft: async (context) => {
          inputs.push(context)
          if (inputs.length === 2) await f.put(marker, randomUUID())
          return {
            draft: '',
            question: '',
            summary: 'Checked pending proofs.',
            progress: { notes: 'Check for updates.', resumeInMinutes: 90 },
          }
        },
      })
    await scan(false)
    const unrelated = await f.assign(second)
    const held = await f.assign(third, undefined, true)
    await f.put(await register('drafts', held), randomUUID())
    await scan(true)
    const before = inputs.length
    await f.put(marker, randomUUID())
    await scan(true)
    const waiting = (await pendingAppWakes(local)).map((w) => w.slug)
    await scan(true)
    await scan(true)
    assert({
      given: 'a planned delay, another ready assignment, an unapproved proposal and an in-flight change',
      should: 'process both versions in the correct workspace without claiming owner feedback or granting approval',
      actual: [
        before,
        inputs.map((input) => [input.assignmentId, input.appWakes, input.newFeedback]),
        waiting,
        (await pendingAppWakes(local)).map((w) => w.slug),
        (await f.store.runs(unrelated)).length,
        (await f.store.runs(held)).length,
        (await f.store.get(held))?.assignment?.awaitingGoAhead,
      ],
      expected: [
        1,
        [
          [id, undefined, false],
          [id, ['proofs'], false],
          [id, ['proofs'], false],
        ],
        ['drafts', 'proofs'],
        ['drafts'],
        0,
        0,
        true,
      ],
    })
  } finally {
    await f.close()
  }
})

test('An agent checkpoints its own work and continues on schedule across a restart and a new day', async () => {
  const f = await fixture()
  const title = 'Compare the catalog'
  const notes = 'Checked ten items. Recheck the pending change before touching that file.'
  const summary = 'Ten items checked. One decision outstanding.'
  const todo = 'Check remaining items'
  const inputs: ai.AgentWorkContext[] = []
  try {
    const id = await f.assign(title)
    const scan = (time: string) =>
      runAgentAssignments({
        ...f.runtime(),
        now: time,
        draft: async (input) => {
          inputs.push(input)
          if (inputs.length === 1)
            return {
              draft: '',
              question: '',
              summary,
              progress: { notes, resumeInMinutes: 20 },
              todos: [
                { title: todo, done: false },
                { title, done: true },
              ],
            }
          if (inputs.length === 2)
            return {
              draft: '',
              question: 'Include the sample?',
              summary: 'Checked all other items.',
              todos: [{ title: todo, done: false, blockedBy: 'owner' }],
            }
          return {
            draft: 'Ready for review.',
            question: '',
            summary: 'All checked.',
            todos: [{ title: todo, done: true }],
          }
        },
        verifyAction: f.execution.verifyAction,
      })
    const firstPass = await scan(today + ' 23:50')
    const before = (await f.store.get(id))!
    const report = guestAssignments({
      store: f.store,
      now: () => '2026-01-13 00:31',
      wakeAgent: async () => {},
      planDay: async () => before,
    })
    const selected = await report.details(id)
    f.changeDay('2026-01-13')
    const early = await scan('2026-01-13 00:09')
    assert({
      given: 'a checkpoint, an attempt to finish the main assignment as a to-do, and a new day',
      should: 'keep one scheduled assignment, carry its link to Today and leave the owner alone',
      actual: [
        firstPass.reviewed,
        before.artifacts.length,
        before.activities.map((a) => [a.title, a.state]),
        selected?.status,
        selected?.summary,
        selected?.draft,
        early.reviewed,
        inputs.length,
        (await f.plan()).includes('?activity=draft'),
        before.assignment?.progress?.resumeAt,
      ],
      expected: [
        1,
        0,
        [
          [title, 'ready'],
          [todo, 'ready'],
        ],
        'queued',
        summary,
        '',
        0,
        1,
        true,
        '2026-01-13 00:10',
      ],
    })
    const secondPass = await scan('2026-01-13 00:10')
    const waiting = await report.details(id)
    const paused = await scan('2026-01-13 00:30')
    assert({
      given: 'a fresh worker at the chosen time',
      should: 'resume once with notes and the assignment checklist and wait when only the owner can unblock the work',
      actual: [
        secondPass.reviewed,
        inputs.length,
        inputs[1]?.progress,
        inputs[1]?.assignmentTodos,
        waiting?.status,
        waiting?.summary,
        paused.reviewed,
      ],
      expected: [
        1,
        2,
        before.assignment?.progress,
        [{ title: todo, done: false }],
        'waiting',
        'Include the sample?',
        0,
      ],
    })
    await report.submit('atlas', { action: 'revise', id, revision: waiting!.revision, feedback: 'Yes.' })
    await scan('2026-01-13 00:32')
    const after = (await f.store.get(id))!
    assert({
      given: 'the owner answers a blocking question',
      should: 'retain the notes and answer for the next turn and send only the verified result to review',
      actual: [
        inputs.length,
        inputs[2]?.progress,
        inputs[2]?.clarifications,
        after.assignment?.progress,
        after.activities[1].state,
        after.artifacts.length,
        (await report.details(id))?.status,
      ],
      expected: [
        3,
        { summary, notes, resumeAt: '2026-01-13 00:31' },
        [{ question: 'Include the sample?', answer: 'Yes.' }],
        undefined,
        'done',
        1,
        'review',
      ],
    })
  } finally {
    await f.close()
  }
})

test('the active scheduler picks up feedback that arrives after a long checkpoint without a second worker', async () => {
  const f = await fixture()
  try {
    const id = await f.assign(second)
    const feedback = 'Start with the evening sessions.'
    const notes = 'Resume from the last confirmed session.'
    const inputs: ai.AgentWorkContext[] = []
    const report = guestAssignments({
      store: f.store,
      now: () => today + ' 08:05',
      wakeAgent: async () => {},
      planDay: async () => (await f.store.get(id))!,
    })
    async function guide(text: string) {
      const revision = (await report.details(id))!.steeringRevision!
      await report.submit('atlas', { action: 'steer', id, revision, feedback: text }, randomUUID())
    }
    f.execution.draft = async (input) => {
      inputs.push(input)
      if (inputs.length === 1)
        return { summary: 'First entry checked.', draft: '', question: '', progress: { notes, resumeInMinutes: 90 } }
      if (inputs.length === 2) await guide(feedback)
      return { summary: 'Done.', draft: 'Ready for review. ' + String(input.feedback), question: '' }
    }
    await f.scan()
    await guide('Group by time.')
    const pass = await f.scan()
    const result = (await report.details(id))!
    assert({
      given: 'a queued correction and another as the scheduler prepares a draft',
      should: 'replace the stale attempt immediately with the corrected input and commit just one draft',
      actual: [
        pass.failed,
        inputs.length,
        inputs[2]?.progress,
        inputs[2]?.feedback,
        result.status,
        result.draft.includes(feedback),
        (await f.store.get(id))?.artifacts.length,
      ],
      expected: [0, 3, inputs[1]?.progress, 'Group by time.\n\n' + feedback, 'review', true, 1],
    })
  } finally {
    await f.close()
  }
})

test('a guest prioritizes competing briefs, parks a partial draft, then resumes only the affected work', async () => {
  const f = await fixture()
  try {
    await f.put(path.join(f.book, 'goals/active/Library.md'), 'Increase library readership')
    await f.put(path.join(f.book, 'decisions/2026/decided/01/Launch.md'), 'Use the approved statement')
    await f.put(path.join(f.book, 'ai/memory/Launch.md'), 'Opening release needs a quote')
    await f.put(path.join(f.book, 'ai/memory/Private.md'), '---\nscope:\n  project: Private\n---\nOpening embargo')
    await f.put(
      f.file(),
      '---\ncreated: ' +
        today +
        '\n---\n\n# ' +
        today +
        '\n\n## Most Important\n\n- Private focus\n\n## Commitments\n\n- Confirm timing\n\n## Reminders\n\n- Read later\n',
    )
    const project = await createWorkstreamStore(f.local).create({ title: 'Atlas reference' }, today + ' 07:00')
    const id = await f.assign(first, '2026-01-13')
    await f.assign(third)
    await f.assign(second, '2026-01-16')
    const scan = await f.scan()
    const partial = (await f.store.get(id))!
    const snapshot = JSON.stringify(f.requests[0]?.state)
    const context = f.requests[0].state as { projects: { id: string }[] }
    const plan = await f.plan()
    assert({
      given: 'an imminent deadline and two other briefs with different decision scores',
      should:
        'use bounded local context to prioritize, prepare the partial draft, then work through both remaining assignments',
      actual: [
        scan.reviewed,
        scan.errors,
        f.calls.slice(),
        f.requests.length,
        context.projects.map(({ id }) => id),
        Object.keys(f.requests[0].questions).length,
        [
          profile,
          'Increase library readership',
          'Use the approved statement',
          'Opening release needs a quote',
          'Confirm timing',
        ].every((v) => snapshot.includes(v)),
        snapshot.includes('Opening embargo'),
        snapshot.includes('Read later'),
        f.plans[0].indexOf(first) < f.plans[0].indexOf(second),
        f.plans[1].indexOf(second) < f.plans[1].indexOf(first),
        partial.artifacts.length,
        partial.activities[0].waitingFor,
        partial.history.some((h) => h.kind === 'prioritized' && h.summary.includes('2026-01-13')),
        plan.includes(question),
        plan.includes('Ready for owner review'),
        plan.includes('Private focus'),
        plan.includes('Read later'),
        plan.split('?activity=draft').length - 1,
      ],
      expected: [
        3,
        [],
        [first, second, third],
        1,
        [project.id],
        15,
        true,
        false,
        false,
        true,
        true,
        1,
        question,
        true,
        true,
        true,
        true,
        true,
        3,
      ],
    })
    const before = await stat(f.file())
    await f.scan()
    const after = await stat(f.file())
    const linked = async () =>
      (
        await resolveWorkstreamDayItems(f.store, today, today, [
          { raw: '[Opening release](/workstreams/' + id + '?activity=draft)', text: first, link: null, done: false },
        ])
      )[0].text
    const waiting = await linked()
    await f.evidence(quote)
    const more = await f.scan()
    await f.evidence(quote + ' Another note.')
    const quiet = await f.scan()
    const updated = (await f.store.get(id))!
    assert({
      given: 'one linked activity before and after a verified collection delivery',
      should: 'show the status on the same open to-do',
      actual: [waiting, await linked()],
      expected: [first + ' · Waiting for input', first + ' · Ready for review'],
    })
    assert({
      given: 'another process checking the same inputs, a supplied quote, then a later edit after verification',
      should: 'leave idle Markdown alone and resume exactly once, keeping the result behind owner review',
      actual: [
        before.mtimeMs === after.mtimeMs,
        more.reviewed,
        quiet.reviewed,
        f.requests.length,
        f.calls,
        updated.activities[0].actionVerification?.outcome,
        updated.activities[0].state,
        updated.artifacts.length,
        updated.history.some((h) => h.summary.includes('New evidence')),
        updated.assignment?.approvedDigest,
      ],
      expected: [true, 1, 0, 1, [first, second, third, first], 'accepted', 'waiting', 2, true, undefined],
    })
  } finally {
    await f.close()
  }
})

test('reassess between drafts and respect approval, cancellation and removed focus rows', async () => {
  const f = await fixture()
  try {
    const proposal = await f.assign('Unapproved story', today, true)
    const later = await f.assign(third)
    await f.assign(second)
    const draft = f.execution.draft!
    f.execution.draft = async (...args) => {
      if (args[0].title === second) {
        await f.assign(first, today)
        const canceled = (await f.store.get(later))!
        await f.store.put({ ...canceled, state: 'canceled' }, canceled.revision)
      }
      return draft(...args)
    }
    const scan = await f.scan()
    await f.put(f.file(), (await f.plan()).replace(/^- .*Opening release.*$/m, '- My edited focus'))
    await f.evidence(quote)
    await f.scan()
    const edited = await f.plan()
    f.changeDay('2026-01-13')
    await f.scan()
    const tomorrow = await f.plan()
    assert({
      given: 'an owner cancellation, an urgent arrival during work, a proposed story and an edited priority',
      should:
        'discard the stale plan, keep the proposal on hold, preserve the edit and carry only outstanding activities',
      actual: [
        scan.errors,
        f.calls,
        (await f.store.get(proposal))?.assignment?.awaitingGoAhead,
        edited.includes('My edited focus'),
        edited.split(first).length - 1,
        tomorrow.includes(third),
        tomorrow.split('?activity=draft').length - 1,
      ],
      expected: [[], [second, first, first], true, true, 1, false, 3],
    })
  } finally {
    await f.close()
  }
})

test('failed attempts and missing decision keys cannot make the queue spin or strand other assignments', async () => {
  const f = await fixture()
  try {
    const id = await f.assign(first, '2026-01-15')
    await f.assign(second, '2026-01-19')
    const draft = f.execution.draft!
    let failures = 0,
      decisions = 0
    const unavailable = {
      ask: async () => {
        decisions++
        throw new Error('Offline')
      },
    } as unknown as DecisionModel
    f.execution.draft = async (...args) => {
      if (args[0].title === first) {
        failures++
        throw new Error('Interrupted provider')
      }
      return draft(...args)
    }
    const limited = await f.scan(1, unavailable)
    const rest = await f.scan(undefined, unavailable)
    await f.scan(undefined, unavailable)
    const failed = (await f.store.get(id))!
    assert({
      given: 'an unavailable decision model, one failed draft, a limited pass and two restarts',
      should: 'use the earlier deadline, record the failure, reuse scores and finish the other work once',
      actual: [limited.failed, rest.reviewed, Boolean(failed.sky!.error), failures, decisions, f.calls],
      expected: [1, 1, true, 1, 1, [second]],
    })
  } finally {
    await f.close()
  }
})
test('work that is cut off continues by itself, keeps retrying within the daily budget and never holds up the rest', async () => {
  const f = await fixture()
  const limits = new Map<AbortSignal, AbortController>()
  const timer = spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const limit = new AbortController()
    limits.set(limit.signal, limit)
    return limit.signal
  })
  const draft = f.execution.draft!
  const verify = spyOn(ai, 'assessAssignment').mockImplementation(f.execution.verifyAction!)
  let long = true
  const work = async (...[input, signal, checks]: Parameters<typeof draft>) => {
    if (input.title === third && long) {
      f.calls.push(third)
      limits.get(signal)!.abort(new DOMException('The operation timed out.', 'TimeoutError'))
      signal.throwIfAborted()
    }
    return draft(input, signal, checks)
  }
  f.execution.draft = work
  const woken = spyOn(legacy, 'draftAssignment').mockImplementation(work)
  try {
    const id = await f.assign(third, today)
    await f.assign(second)
    const host = createAssignmentHost(f.local)
    // Simulate a handoff under the retired scheduler to verify historical records.
    host.wakeAgent = () =>
      runAgentAssignments({ ...f.runtime(), store: host.store, now: today + ' 09:30', trigger: 'context' })
    spyOn(host.store, 'today').mockReturnValue(today)
    let pass: Promise<unknown> | undefined
    const guest = guestAssignments({ ...host, wakeAgent: () => (pass = host.wakeAgent!()) })
    const seen: unknown[] = []
    const look = async () => {
      const { status, summary } = (await guest.details(id))!
      seen.push([status, summary.includes('Time ran out'), summary.includes('4 times in a row')])
    }
    const scans = [await f.scan()]
    await look()
    scans.push(await f.scan(), await f.scan())
    f.changeDay('2026-01-13')
    scans.push(await f.scan())
    await look()
    scans.push(await f.scan())
    const unattended = f.calls.filter((title) => title === third).length
    const plan = await f.plan()
    const byHand = await runAssignment({ ...f.runtime(), ...f.execution, id, now: '2026-01-13 09:00' })
    long = false
    await host.wakeAgent!()
    await pass
    await look()
    assert({
      given: 'an assignment that runs out of time across several scans and two days',
      should: 'finish the other work and continue automatically under its actual budget',
      actual: [
        f.calls,
        unattended,
        plan.includes('4 times in a row'),
        byHand.status,
        scans.map((scan) => [scan.failed, scan.reviewed]),
        (await host.store.runs(id)).filter((run) => run.status === 'interrupted').length,
        seen,
      ],
      expected: [
        [third, second, third, third, third, third, third, third],
        5,
        false,
        'interrupted',
        [
          [0, 2],
          [0, 1],
          [0, 1],
          [0, 1],
          [0, 1],
        ],
        6,
        [
          ['queued', true, false],
          ['queued', true, false],
          ['review', false, false],
        ],
      ],
    })
  } finally {
    woken.mockRestore()
    verify.mockRestore()
    timer.mockRestore()
    await f.close()
  }
})

test('the ranking cache follows material context and the current typed decision preset', async () => {
  const f = await fixture()
  try {
    const runtime = f.runtime()
    const configure = (profile?: string) =>
      f.put(
        f.settings,
        JSON.stringify({
          agent: { name: 'Atlas', role: 'Press relations' },
          ai: {
            decisionRoles: { default: 'default-typesafe-jev' },
            taskAssignments: profile ? { 'agent-priority': { kind: 'preset', value: profile } } : {},
          },
        }),
      )
    await configure()
    const defaults = runtime.agentWorkload()!.preset
    for (const title of ['Sample A', 'Sample B', 'Sample C', second, third]) await f.assign(title)
    await f.scan(1)
    await f.scan(1)
    const reused = f.requests.length
    await f.put(path.join(f.book, 'goals/active/Plan.md'), 'Finish the analysis this week')
    await f.scan(1)
    await configure('default-subq-snap')
    const pinned = runtime.agentWorkload()!.preset
    await f.scan(1)
    await configure()
    await f.scan()
    assert({
      given: 'five same-day assignments, a changed goal and a preset change between passes',
      should: 'reuse scores across a restart, prioritize by score, and reconsider only after the inputs change',
      actual: [
        defaults,
        reused,
        f.calls.slice(0, 2),
        f.requests.length,
        JSON.stringify(f.requests[1]?.state).includes('Finish the analysis this week'),
        pinned,
        runtime.agentWorkload()!.preset,
        f.calls.length,
      ],
      expected: ['default-typesafe-jev', 1, [second, third], 3, true, 'default-subq-snap', 'default-typesafe-jev', 5],
    })
  } finally {
    await f.close()
  }
})

test('rejected drafts receive a bounded immediate correction and then wait for help', async () => {
  const f = await fixture()
  try {
    const id = await f.assign(third)
    const check = f.execution.verifyAction!
    let attempts = 0
    f.execution.draft = async (input) => ({
      draft: 'Ready for review. Version ' + ++attempts,
      summary: String(input.qualityCheck ?? 'First pass'),
      question: '',
    })
    f.execution.verifyAction = async (...args) => ({
      ...(await check(...args)),
      satisfied: false,
      rationale: 'Check the totals.',
    })
    const scan = await f.scan()
    f.changeDay('2026-01-14')
    await f.scan()
    const work = (await f.store.get(id))!
    assert({
      given: 'the independent checker finds the same unresolved issue after a new revision',
      should: 'revise right away once, preserve both drafts and avoid trying again just because time passed',
      actual: [
        scan.reviewed,
        attempts,
        work.artifacts.length,
        work.activities[0].state,
        work.sky!.lastSummary?.includes('Check the totals.'),
        f.requests.length,
      ],
      expected: [2, 2, 2, 'waiting', true, 0],
    })
  } finally {
    await f.close()
  }
})

test('concurrent wakes, dependencies and revoked grants never bypass the assignment checks', async () => {
  const f = await fixture()
  try {
    const dependency = await f.assign(first)
    const blocked = await f.assign('Follow up')
    const revoked = await f.assign(second)
    const work = (await f.store.get(blocked))!
    work.activities[0].requires = [{ workstreamId: dependency, activityId: 'draft', result: 'Reviewed announcement' }]
    await f.store.put(work, work.revision)
    let overlap = 0
    const model = {
      ask: async (request: DecisionRequest) => {
        const prior = (await f.store.get(revoked))!
        await f.store.configureSky(revoked, { ...prior.sky!, mode: 'off' }, prior.revision)
        overlap = (await f.scan()).reviewed
        return f.model.ask(request)
      },
    } as unknown as DecisionModel
    const pass = await f.scan(undefined, model)
    const whileBlocked = await f.plan()
    const parent = (await f.store.get(dependency))!
    parent.activities[0].state = 'done'
    parent.activities[0].result = 'Reviewed announcement'
    await f.store.put({ ...parent, state: 'completed' }, parent.revision)
    const resume = await f.scan()
    assert({
      given: 'a dependency, an overlapping scan and a grant revoked while ranking',
      should: 'recheck authority, skip blocked work without running it, and advance as soon as the dependency clears',
      actual: [
        overlap,
        pass.reviewed,
        pass.errors,
        whileBlocked.includes('Waiting for a prerequisite'),
        resume.reviewed,
        f.requests.length,
        f.calls,
      ],
      expected: [0, 1, [], true, 1, 1, [first, 'Follow up']],
    })
  } finally {
    await f.close()
  }
})
test('an owner handoff immediately wakes the same supervised queue without waiting for the next scan', async () => {
  const f = await fixture()
  const draft = spyOn(legacy, 'draftAssignment').mockImplementation(f.execution.draft!)
  const verify = spyOn(ai, 'assessAssignment').mockImplementation(f.execution.verifyAction!)
  try {
    const host = createAssignmentHost(f.local)
    // Simulate a handoff under the retired scheduler to verify historical records.
    host.wakeAgent = () =>
      runAgentAssignments({ ...f.runtime(), store: host.store, now: today + ' 09:30', trigger: 'context' })
    spyOn(host.store, 'today').mockReturnValue(today)
    const passes: Promise<unknown>[] = []
    const guest = guestAssignments({
      ...host,
      wakeAgent: () => {
        const pending = host.wakeAgent!()
        passes.push(pending)
        return pending
      },
    })
    const assigned = await guest.submit('atlas', {
      action: 'assign',
      requestId: randomUUID(),
      title: second,
      brief: 'Prepare the announcement.',
    })
    await Promise.all(passes)
    const id = assigned.selected!.id
    const ready = await guest.details(id)
    const focused = (await f.plan()).includes('/agents/_self/work/' + id + ')')
    await guest.submit('atlas', { action: 'approve', id, revision: ready!.revision })
    await Promise.all(passes)
    assert({
      given: 'a handoff followed by approval through the owner protocol',
      should: 'draft once immediately, show the assignment on Today and clear its priority on approval',
      actual: [
        passes.length,
        ready?.status,
        f.calls,
        focused,
        (await f.plan()).includes('/agents/_self/work/' + id + ')'),
        (await host.store.runs(id)).map((r) => r.trigger),
        (await guest.details(id))?.status,
      ],
      expected: [2, 'review', [second], true, false, ['context'], 'approved'],
    })
  } finally {
    draft.mockRestore()
    verify.mockRestore()
    await f.close()
  }
})

test('The agent drains ready work fairly without a timer, honors a daily budget and resumes after reset', async () => {
  const f = await fixture()
  try {
    await f.put(path.join(f.book, 'me/about.md'), profile)
    await f.put(
      f.settings,
      JSON.stringify({ agent: { name: 'Atlas', role: 'Writer', work: { minutes: 15, missions: 2, runsPerDay: 3 } } }),
    )
    const id = await f.assign(second)
    await f.assign(first)
    let items = 0
    f.execution.draft = async (input) => {
      f.calls.push(String(input.title))
      if (input.title === second && ++items < 4)
        return {
          draft: '',
          question: '',
          summary: 'Completed item ' + items,
          progress: { notes: 'Continue with item ' + (items + 1) },
        }
      return { draft: 'Ready for review.', question: '', summary: 'Prepared.' }
    }
    await f.scan()
    const grant = await f.store.getGrant(id)
    const held = await f.store.get(id)
    await f.scan()
    const beforeReset = f.calls.slice()
    f.changeDay('2026-01-13')
    await f.scan()
    assert({
      given: 'two ready assignments, one with more items than the daily budget',
      should: 'give both a turn, continue immediately, hold only until reset and resume without an owner retry',
      actual: [grant.maxRunsPerDay, held?.assignment?.progress?.notes, beforeReset, f.calls],
      expected: [
        undefined,
        'Continue with item 4',
        [second, first, second, second],
        [second, first, second, second, second],
      ],
    })
  } finally {
    await f.close()
  }
})

test('An owner correction goes before urgent background work without bypassing the daily cap', async () => {
  const f = await fixture()
  try {
    await f.put(
      f.settings,
      JSON.stringify({ agent: { name: 'Atlas', role: 'Writer', work: { minutes: 15, missions: 2, runsPerDay: 2 } } }),
    )
    const id = await f.assign(third)
    const report = guestAssignments({
      store: f.store,
      now: () => today + ' 08:00',
      wakeAgent: async () => {},
      planDay: async () => (await f.store.get(id))!,
    })
    const inputs: ai.AgentWorkContext[] = []
    f.execution.draft = async (context) => {
      f.calls.push(String(context.title))
      inputs.push(context)
      return {
        draft: '',
        question: '',
        summary: 'Reviewed another section.',
        progress: { notes: 'Continue at the following section.' },
      }
    }
    await f.scan(1)
    const initial = (await report.details(id))!
    await f.assign(second, today)
    const feedback = 'Revisit every section and include its sources.'
    f.store.interpretFeedback = async () => ({ scope: 'assignment', next: 'Check every source.' })
    const saved = (
      await report.submit('atlas', { action: 'steer', id, feedback, revision: initial.steeringRevision! }, randomUUID())
    ).selected!
    await f.scan(1)
    const after = (await report.details(id))!
    const scoring = f.requests.length
    await f.scan(1)
    assert({
      given: 'an assignment with one run left, a higher scoring assignment due today and new owner guidance',
      should: 'read the feedback first without scoring, then return to ordinary work at the hard ceiling',
      actual: [
        initial.dailyLimit,
        saved.dailyLimit,
        saved.feedbackStatus?.status,
        scoring,
        f.calls,
        inputs[1]?.feedback,
        inputs[1]?.ownerDirection,
        inputs.map((input) => input.newFeedback),
        after.feedbackStatus?.status,
        after.dailyLimit?.used,
      ],
      expected: [
        undefined,
        undefined,
        'saved',
        0,
        [third, third, second],
        feedback,
        [{ scope: 'assignment', answered: false, next: 'Check every source.', feedback, about: undefined }],
        [false, true, false],
        'received',
        2,
      ],
    })
  } finally {
    await f.close()
  }
})

test('Bounded scans yield after their limit or time budget while preserving round-robin fairness across passes', async () => {
  const f = await fixture()
  try {
    await f.put(path.join(f.book, 'me/about.md'), profile)
    const a = await f.assign(second)
    const b = await f.assign(third)
    const c = await f.assign(first)
    const progress = new Map<string, number>()
    f.execution.draft = async (input) => {
      const title = String(input.title)
      const count = (progress.get(title) ?? 0) + 1
      progress.set(title, count)
      f.calls.push(title)
      return {
        draft: '',
        question: '',
        summary: `${title} step ${count}`,
        progress: { notes: `Continue ${title} step ${count + 1}`, resumeInMinutes: 0 },
      }
    }
    const pass1 = await f.scan(2)
    const pass2 = await f.scan(2)
    const pass3 = await f.scan(2)
    // Also verify time-slice budget stops a pass after one slow attempt even when limit allows two.
    let elapsed = 0
    const run = f.runtime()
    const sliced = await runAgentAssignments({
      ...run,
      ...f.execution,
      draft: async (input) => {
        elapsed += 5000
        return f.execution.draft!(input, new AbortController().signal)
      },
      agentWorkload: () => ({ ...run.agentWorkload()!, model: () => f.model }),
      now: today + ' 08:00',
      limit: 2,
      maxDurationMs: 2000,
      clock: () => elapsed,
    })
    assert({
      given: 'three checkpointing assignments across bounded passes and a time-sliced pass',
      should: 'yield after each bound and rotate fairly across all three assignments using persisted turns',
      actual: [
        [pass1.reviewed, pass2.reviewed, pass3.reviewed],
        f.calls.slice(0, 6),
        sliced.reviewed,
        f.calls.length,
        Boolean(a && b && c),
      ],
      expected: [[2, 2, 2], [second, third, first, second, third, first], 1, 7, true],
    })
  } finally {
    await f.close()
  }
})

test('Unrelated peer churn does not abort assignments, and a relevant mid-run 409 recovers automatically on the next scan', async () => {
  const f = await fixture()
  try {
    // Part A: An unrelated peer linked via relations mutates mid-run -> commit succeeds on Scan 1.
    const peer = await f.store.create({ title: 'Sibling project', outcome: 'Track side notes.' }, today + ' 08:00')
    const idA = await f.assign(second)
    const workA = (await f.store.get(idA))!
    await f.store.put(
      { ...workA, relations: [{ targetId: peer.id, kind: 'related', reason: 'Same launch week.' }] },
      workA.revision,
    )
    // Part B: A relevant prerequisite mutates mid-run -> 409 interrupts cleanly and Scan 2 succeeds without freezing.
    const dep = await f.store.create(
      {
        title: 'Prerequisite project',
        state: 'active',
        activities: [
          ActivitySchema.parse({ id: 'prep', title: 'Prep data', state: 'done', result: 'Initial prep result.' }),
        ],
      },
      today + ' 08:00',
    )
    const idB = await f.assign(third)
    const workB = (await f.store.get(idB))!
    workB.activities[0].requires = [{ workstreamId: dep.id, activityId: 'prep', result: 'Prep data.' }]
    await f.store.put(workB, workB.revision)

    let mutatedPeer = false
    let mutatedDep = false
    f.execution.draft = async (input) => {
      const title = String(input.title)
      f.calls.push(title)
      if (title === second && !mutatedPeer) {
        mutatedPeer = true
        const latestPeer = (await f.store.get(peer.id))!
        await f.store.put({ ...latestPeer, notes: 'Updated unrelated peer notes mid-run.' }, latestPeer.revision)
      }
      if (title === third && !mutatedDep) {
        mutatedDep = true
        const latestDep = (await f.store.get(dep.id))!
        latestDep.activities[0].result = 'Revised prep result mid-run.'
        await f.store.put(latestDep, latestDep.revision)
      }
      return { draft: 'Ready for review. ' + title, question: '', summary: 'Prepared.' }
    }

    const scan1 = await f.scan()
    const afterScan1A = (await f.store.get(idA))!
    const afterScan1B = (await f.store.get(idB))!
    const runsB1 = await f.store.runs(idB)
    const scan2 = await f.scan()
    const afterScan2B = (await f.store.get(idB))!

    assert({
      given: 'an unrelated peer mutation and a relevant prerequisite mutation mid-run',
      should: 'commit through unrelated peer churn and recover automatically from prerequisite 409 on Scan 2',
      actual: {
        scan1Failed: scan1.failed,
        scan1ArtifactsA: afterScan1A.artifacts.length,
        scan1ArtifactsB: afterScan1B.artifacts.length,
        scan1RunStatusB: runsB1[0]?.status,
        scan1RunErrorB: runsB1[0]?.error,
        scan1SkyErrorB: afterScan1B.sky!.error,
        scan2Failed: scan2.failed,
        scan2Reviewed: scan2.reviewed,
        scan2ArtifactsB: afterScan2B.artifacts.length,
        calls: f.calls,
      },
      expected: {
        scan1Failed: 0,
        scan1ArtifactsA: 1,
        scan1ArtifactsB: 0,
        scan1RunStatusB: 'interrupted',
        scan1RunErrorB: undefined,
        scan1SkyErrorB: undefined,
        scan2Failed: 0,
        scan2Reviewed: 1,
        scan2ArtifactsB: 1,
        calls: [second, third, third],
      },
    })
  } finally {
    await f.close()
  }
})

test('effortLimit counts runs by the notebook local calendar day rather than resetting at 00:00 UTC', async () => {
  const grant = {
    mode: 'drive' as const,
    instruction: '',
    reviewEveryHours: 1,
    maxRunsPerDay: 2,
    decisionPolicies: {},
    actionPolicies: {},
    revision: 'rev-1',
  }
  const runs = [
    {
      id: 'run-1',
      workstreamId: 'atlas',
      status: 'completed' as const,
      trigger: 'scheduled' as const,
      started: '2026-01-12 22:00',
      day: '2026-01-12',
      summary: 'Morning local run.',
      artifactIds: [],
    },
    {
      id: 'run-2',
      workstreamId: 'atlas',
      status: 'completed' as const,
      trigger: 'scheduled' as const,
      started: '2026-01-13 01:00',
      day: '2026-01-12',
      summary: 'Afternoon local run after 00:00 UTC.',
      artifactIds: [],
    },
  ]
  const sameLocalDay = effortLimit(grant, runs, '2026-01-12')
  const nextLocalDay = effortLimit(grant, runs, '2026-01-13')
  assert({
    given: 'two runs straddling 00:00 UTC on the same local calendar day',
    should: 'enforce the limit on the local day without claiming 00:00 UTC and reset when the local day advances',
    actual: [
      Boolean(sameLocalDay?.includes('today’s effort limit')),
      Boolean(sameLocalDay?.includes('00:00 UTC')),
      nextLocalDay,
    ],
    expected: [true, false, undefined],
  })
})
