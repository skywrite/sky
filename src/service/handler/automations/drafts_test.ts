import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type * as Config from '#config'
import type { AutomationCommand, AutomationProposal } from '#lib/automations/setupTypes.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { configureAutomation, proposalFromDraft } from './configure.ts'
import { createAutomationsHost } from './createAutomationsHost.ts'
import { AutomationDraftError, createAutomationDraftStore, type AutomationDraft } from './drafts.ts'
import { createAutomationRoutes } from './mod.ts'

const CATALOG: AutomationCommand[] = [
  {
    name: 'recap:journal',
    description: 'Recap saved journal activity.',
    source: 'local',
    flags: [
      { name: 'day', kind: 'arg', type: 'plainDate', description: 'Day to recap' },
      { name: 'no-editor', kind: 'flag', type: 'bool', description: 'Leave editor closed' },
    ],
  },
]

function makeProposal(time: string, name = 'weekday-recaps'): AutomationProposal {
  const draft = configureAutomation(
    {
      name,
      commands: [{ run: 'recap:journal', args: { day: 'yesterday', noEditor: true } }],
      at: [`EVERY-WEEKDAY ${time}`],
      brief: `Prepare yesterday's recaps at ${time}.`,
    },
    { commands: CATALOG, existingNames: new Set(), today: new PlainDate('2025-03-15') },
  )
  return proposalFromDraft(draft)
}

function makeDraft(requestId: string, time: string): AutomationDraft {
  const proposal = makeProposal(time)
  return {
    requestId,
    request: "Prepare yesterday's recaps every weekday at 7am",
    answers: [],
    choices: [],
    answer: '',
    sources: { include: ['Journal'], exclude: ['Private Notes'], setupOnly: ['Examples'] },
    edited: time === '08:15' ? ['schedule'] : [],
    setup: proposal.setup,
    proposal,
    proposals: [],
    gaps: [],
    related: [],
    destination: 'automation',
    understanding: 'Weekday journal recaps.',
    reply: 'Ready to review.',
    question: null,
    step: 'review',
  }
}

test('automation drafts persist revisions, reject stale writes, and prevent delayed saves from reviving discards', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-auto-drafts-'))
  const trashDir = path.join(root, 'trash')
  try {
    const store = createAutomationDraftStore(root, trashDir)
    const id = crypto.randomUUID()

    const r1 = await store.save(makeDraft(id, '07:00'), 0)
    const r2 = await store.save(makeDraft(id, '08:15'), r1.revision)

    // Stale write against revision 1 must fail with 409
    let staleStatus = 0
    try {
      await store.save(makeDraft(id, '06:30'), r1.revision)
    } catch (err) {
      staleStatus = err instanceof AutomationDraftError ? err.status : 0
    }

    // Reload preserves latest revision, sources/exclusions, and earlier proposal snapshot
    const opened = await store.get(id)
    const saved = 'data' in opened ? opened : null

    // Discard moves draft to OS Trash and writes tombstone blocking delayed saves
    await store.discard(id, r2.revision)
    let delayedSaveStatus = 0
    try {
      await store.save(makeDraft(id, '09:00'), r2.revision)
    } catch (err) {
      delayedSaveStatus = err instanceof AutomationDraftError ? err.status : 0
    }
    let reopenDiscardedStatus = 0
    try {
      await store.get(id)
    } catch (err) {
      reopenDiscardedStatus = err instanceof AutomationDraftError ? err.status : 0
    }
    const trashed = await readdir(trashDir)

    assert({
      given: 'durable revisions, a stale write, and a delayed save after discard',
      should: 'keep proposal history and source selections, reject stale writes, trash the draft, and block revival',
      actual: [
        r1.revision,
        r2.revision,
        staleStatus,
        saved?.data.proposal?.trigger,
        saved?.data.proposals.length,
        saved?.data.sources,
        delayedSaveStatus,
        reopenDiscardedStatus,
        trashed.some((name) => name.includes(id)),
      ],
      expected: [
        1,
        2,
        409,
        'EVERY-WEEKDAY 08:15',
        2,
        { include: ['Journal'], exclude: ['Private Notes'], setupOnly: ['Examples'] },
        409,
        404,
        true,
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('first proof: revision-bound approval rejects stale revisions and idempotently retries after a lost response', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-auto-approve-'))
  try {
    const store = createAutomationDraftStore(root, path.join(root, 'trash'))
    const id = crypto.randomUUID()

    const r1 = await store.save(makeDraft(id, '07:00'), 0)
    const r2 = await store.save(makeDraft(id, '08:15'), r1.revision)

    let commitCalls = 0
    let committedContents = ''

    // Stale approval for r1 (07:00) must be rejected and never invoke commit
    let staleBeforeStatus = 0
    try {
      await store.approve(id, r1.revision, async (_d, proposal) => {
        commitCalls++
        committedContents = proposal.contents
        return { name: proposal.name, revised: false }
      })
    } catch (err) {
      staleBeforeStatus = err instanceof AutomationDraftError ? err.status : 0
    }

    // Approve r2 (08:15)
    const first = await store.approve(id, r2.revision, async (_d, proposal) => {
      commitCalls++
      committedContents = proposal.contents
      return { name: proposal.name, revised: false }
    })

    // Simulated lost response: client retries approving the exact same revision r2
    const retry = await store.approve(id, r2.revision, async (_d, proposal) => {
      commitCalls++
      return { name: proposal.name, revised: false }
    })

    // Stale approval after activation must also fail and never overwrite 08:15
    let staleAfterStatus = 0
    try {
      await store.approve(id, r1.revision, async () => {
        commitCalls++
        return { name: 'weekday-recaps', revised: false }
      })
    } catch (err) {
      staleAfterStatus = err instanceof AutomationDraftError ? err.status : 0
    }

    // Opening the approved draft URL points directly to the saved automation
    const afterOpen = await store.get(id)

    assert({
      given: 'an automation draft updated from 07:00 to 08:15, approved, and retried',
      should: 'reject stale approvals, commit exactly once at 08:15, and return the same routine on retry',
      actual: [
        staleBeforeStatus,
        first,
        retry,
        staleAfterStatus,
        commitCalls,
        committedContents.includes('EVERY-WEEKDAY 08:15'),
        committedContents.includes('07:00'),
        afterOpen,
      ],
      expected: [
        409,
        { ok: true, name: 'weekday-recaps', revision: 2, revised: false, idempotent: false },
        { ok: true, name: 'weekday-recaps', revision: 2, revised: false, idempotent: true },
        409,
        1,
        true,
        false,
        { automationName: 'weekday-recaps', revision: 2, revised: false },
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('createAutomationsHost enforces command and required-argument validation consistently across preview, create, and save', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-auto-host-val-'))
  try {
    const config = {
      DIR_BASE: path.join(root, 'notebook'),
      DIR_STATE: path.join(root, 'state'),
      DIR_AUTOMATIONS: path.join(root, 'notebook', 'automations'),
      FILE_AUTOMATIONS_STATE: path.join(root, 'state', 'automations.json'),
    } as typeof Config
    await mkdir(config.DIR_AUTOMATIONS, { recursive: true })
    const host = createAutomationsHost(config, {})
    const app = createAutomationRoutes(host)

    // Unknown command rejected on create (previously bypassed Automation.fromMarkdown alone)
    const badCreate = await host.create(
      'unknown-cmd',
      `---
run: nonexistent:command
at: EVERY-WEEKDAY 07:00
status: active
created: 2025-03-15
---

Should fail validation.
`,
    )

    // Valid command missing required arg (automations:draft requires `request`) rejected on create
    const missingArgCreate = await host.create(
      'missing-req-arg',
      `---
run: automations:draft
at: EVERY-WEEKDAY 07:00
status: active
created: 2025-03-15
---

Missing required request argument.
`,
    )

    // Valid creation + idempotent retry with same operationId
    const validCharter = `---
run: day:start
at: EVERY-WEEKDAY 07:00
status: active
created: 2025-03-15
---

Start the weekday morning.
`
    const created1 = await host.create('weekday-start', validCharter, 'op-weekday-start-1')
    const created2 = await host.create('weekday-start', validCharter, 'op-weekday-start-1')

    // Invalid edit rejected on save, leaving active charter untouched
    const badSave = await host.save('weekday-start', validCharter.replace('day:start', 'nonexistent:command'))
    const onDisk = await readFile(path.join(config.DIR_AUTOMATIONS, 'weekday-start.md'), 'utf8')

    // Draft approve endpoint over HTTP rejects stale revision with 409
    const draftId = crypto.randomUUID()
    const draftPayload = {
      requestId: draftId,
      request: 'Start weekday mornings at 7:00',
      answers: [],
      choices: [],
      answer: '',
      sources: { include: [], exclude: [], setupOnly: [] },
      edited: [],
      setup: { commands: [{ run: 'day:start', args: {} }], at: ['EVERY-WEEKDAY 07:00'], name: 'weekday-start-2' },
      proposal: {
        name: 'weekday-start-2',
        contents: validCharter,
        run: 'day:start',
        commands: [{ run: 'day:start', args: {} }],
        trigger: 'EVERY-WEEKDAY 07:00',
        frame: 'local',
        brief: 'Start the weekday morning.',
        revised: false,
        setup: { commands: [{ run: 'day:start', args: {} }], at: ['EVERY-WEEKDAY 07:00'], name: 'weekday-start-2' },
      },
      proposals: [],
      gaps: [],
      related: [],
      destination: 'automation',
      understanding: 'Weekday day start.',
      reply: 'Ready.',
      question: null,
      step: 'review',
    }
    const save1 = await app.request('http://localhost/drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: 0, data: draftPayload }),
    })
    const { revision: rev1 } = (await save1.json()) as { revision: number }
    const updatedCharter = validCharter.replace('07:00', '08:15')
    const save2 = await app.request('http://localhost/drafts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        revision: rev1,
        data: {
          ...draftPayload,
          proposal: { ...draftPayload.proposal, contents: updatedCharter, trigger: 'EVERY-WEEKDAY 08:15' },
        },
      }),
    })
    const { revision: rev2 } = (await save2.json()) as { revision: number }
    const staleApprove = await app.request(`http://localhost/drafts/${draftId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: rev1 }),
    })
    const validApprove = await app.request(`http://localhost/drafts/${draftId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: rev2 }),
    })
    const retryApprove = await app.request(`http://localhost/drafts/${draftId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: rev2 }),
    })
    const savedSecond = await readFile(path.join(config.DIR_AUTOMATIONS, 'weekday-start-2.md'), 'utf8')

    assert({
      given: 'invalid creates/saves, idempotent retries, and HTTP draft approval',
      should:
        'enforce full command and required-arg validation everywhere and keep stale approvals from restoring old schedules',
      actual: [
        badCreate.kind === 'invalid' && badCreate.message.includes('not a command'),
        missingArgCreate.kind === 'invalid' && missingArgCreate.message.includes('needs an argument: request'),
        created1,
        created2,
        badSave.kind === 'invalid' && badSave.message.includes('not a command'),
        onDisk === validCharter,
        staleApprove.status,
        validApprove.status,
        retryApprove.status,
        savedSecond.includes('08:15') && !savedSecond.includes('07:00'),
      ],
      expected: [true, true, { kind: 'created' }, { kind: 'created' }, true, true, 409, 200, 200, true],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
