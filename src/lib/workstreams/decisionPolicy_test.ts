import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { assert, test } from '#test'
import { DecisionPolicySchema, DecisionResolutionSchema } from './decisionPolicy.ts'
import { WorkstreamStore } from './store.ts'
import { ActivitySchema } from './types.ts'

test('policy validation rejects ambiguous option identities and money without a currency', () => {
  const duplicate = DecisionPolicySchema.safeParse({
    options: [
      { id: 'a', label: 'First' },
      { id: 'a', label: 'Second' },
    ],
  })
  const money = DecisionPolicySchema.safeParse({ maxAmount: 1000 })
  assert({
    given: 'an ambiguous or incomplete policy',
    should: 'reject it before any model evaluation',
    actual: [duplicate.success, money.success],
    expected: [false, false],
  })
})

test('canonical decision documents preserve delegated attribution across restart and refuse retrospective edits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-decision-policy-'))
  try {
    const store = new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root)
    const original = await store.create(
      {
        title: 'Atlas pilot',
        activities: [
          ActivitySchema.parse({ id: 'scope', title: 'Choose pilot scope', kind: 'decision', state: 'ready' }),
        ],
      },
      '2025-03-15 09:00',
    )
    const record = DecisionResolutionSchema.parse({
      id: 'scope-resolution',
      activityId: 'scope',
      at: '2025-03-15 09:00',
      question: 'Choose pilot scope',
      actor: 'sky',
      runId: 'legacy',
      policyRevision: 'grant-v1',
      outcome: 'resolved',
      choiceId: 'small',
      choiceLabel: 'Small',
      recommendation: 'Small',
      rationale: 'Matches the pilot budget.',
      confidence: 1,
      options: [],
      evidence: [],
      assumptions: [],
      stakeholderEvidence: [],
      risks: [],
      contradictions: [],
      reasons: [],
    })
    const resolution = {
      ...original.activities[0],
      state: 'done' as const,
      result: 'Small',
      decisionResolution: record,
      decisionHistory: [record],
    }
    const saved = await store.put({ ...original, activities: [resolution] }, original.revision)
    const restarted = new WorkstreamStore(store.dir, store.stateDir, root)
    const reloaded = (await restarted.get(saved.id))!
    const decision = reloaded.activities[0]
    const canonical = Document.fromMarkdown(await readFile(path.join(root, decision.decisionPath!), 'utf8'))
    let refused = false
    try {
      await restarted.put(
        {
          ...reloaded,
          activities: [
            {
              ...decision,
              decisionResolution: { ...decision.decisionResolution!, rationale: 'A rewritten justification.' },
            },
          ],
        },
        reloaded.revision,
      )
    } catch {
      refused = true
    }
    let resultRefused = false
    try {
      await restarted.put(
        { ...reloaded, activities: [{ ...decision, result: 'A different choice.' }] },
        reloaded.revision,
      )
    } catch {
      resultRefused = true
    }
    assert({
      given: 'a delegated decision saved in its canonical document',
      should: 'retain evidence and actor attribution and reject overwritten justification',
      actual: [
        decision.state,
        decision.decisionResolution?.actor,
        decision.decisionHistory?.length,
        (canonical.yaml.decisionResolution as { policyRevision: string }).policyRevision,
        refused,
        resultRefused,
        decision.decisionResolution?.question,
      ],
      expected: ['done', 'sky', 1, 'grant-v1', true, true, 'Choose pilot scope'],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
