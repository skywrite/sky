import { mkdir, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { readReminderState, recordReminderCreated } from '#lib/nbfs/reminderState.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createDayRoutes, type DayView } from './mod.ts'

async function withDayApp(
  run: (ctx: {
    app: ReturnType<typeof createDayRoutes>
    stateDir: string
    dayYmd: string
    now: ZonedDateTime
    post: (route: string, body: unknown) => Promise<Response>
    getDay: () => Promise<DayView>
  }) => Promise<void>,
) {
  const root = await makeTempDir({ prefix: 'sky-reminder-actions-' })
  const timeDir = path.join(root, 'time')
  const stateDir = path.join(root, 'state')
  const dayYmd = '2031-04-10'
  const now = new ZonedDateTime({ date: dayYmd, time: '16:00', timezone: 'UTC' })
  const file = path.join(timeDir, dayFile(new PlainDate(dayYmd)))
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(
    file,
    `---\nstarted: 08:00\ntz: UTC\n---\n\n## Reminders\n\n- Renew passport\n- Call Jane Doe\n`,
    'utf8',
  )
  // Seed Renew passport as 70h old (expiring in ~2h) and dayFirstActive at 08:00
  await recordReminderCreated(
    stateDir,
    ['- Renew passport'],
    new ZonedDateTime({ date: '2031-04-07', time: '18:00', timezone: 'UTC' }),
    { reset: true },
  )
  await recordReminderCreated(
    stateDir,
    ['- Call Jane Doe'],
    new ZonedDateTime({ date: '2031-04-07', time: '17:00', timezone: 'UTC' }),
    { reset: true },
  )
  const app = createDayRoutes({
    markdownBaseDir: root,
    timeDir,
    today: () => new PlainDate(dayYmd),
    planningToday: () => new PlainDate(dayYmd),
    now: () => now,
    ownerNames: [],
    reminders: {
      stateDir,
      remindersFile: path.join(timeDir, 'reminders.md'),
      settings: () => ({ autoRollover: true, expireDays: 3 }),
    },
    reminderPriority: { rank: async ({ tasks }) => tasks.map(() => 0), context: async () => [] },
    todoPriority: { rank: async ({ tasks }) => tasks.map(() => 0), context: async () => [] },
  })
  const post = async (route: string, body: unknown) =>
    await app.request(`http://localhost/${dayYmd}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost' },
      body: JSON.stringify(body),
    })
  const getDay = async () => (await (await app.request(`http://localhost/${dayYmd}`)).json()) as DayView
  try {
    await run({ app, stateDir, dayYmd, now, post, getDay })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('Keep resets expiry clock and Undo restores original expiry; editing text preserves age; moving future resets it', async () => {
  await withDayApp(async ({ stateDir, post, getDay }) => {
    const initial = await getDay()
    const passport = initial.record.reminders.find((r) => r.text === 'Renew passport')!
    const callJane = initial.record.reminders.find((r) => r.text === 'Call Jane Doe')!

    // 1. Keep Renew passport -> no longer expiring soon
    const keepRes = await post('/item/reminder/keep', {
      list: passport.list,
      raw: passport.raw,
      occurrence: passport.occurrence,
      revision: passport.revision,
      requestId: '11111111-1111-4111-8111-111111111111',
    })
    const keptBody = (await keepRes.json()) as { view: DayView; undo: string; message: string }
    const afterKeep = keptBody.view.record.reminders.find((r) => r.text === 'Renew passport')!

    // 2. Undo Keep -> returns to expiring soon (~2h)
    const undoKeepRes = await post('/item/reminder/keep/undo', { id: keptBody.undo })
    const afterUndoKeep = ((await undoKeepRes.json()) as DayView).record.reminders.find(
      (r) => r.text === 'Renew passport',
    )!

    // 3. Edit text in place -> preserves original expiry window
    const editRes = await post('/item/edit', {
      list: afterUndoKeep.list,
      raw: afterUndoKeep.raw,
      occurrence: afterUndoKeep.occurrence,
      revision: afterUndoKeep.revision,
      text: 'Renew passport ASAP',
      requestId: '22222222-2222-4222-8222-222222222222',
    })
    const editedView = ((await editRes.json()) as { view: DayView }).view
    const renamed = editedView.record.reminders.find((r) => r.text === 'Renew passport ASAP')!

    // 4. Move Call Jane Doe to tomorrow -> deletes stale age metadata so it starts fresh tomorrow
    const moveRes = await post('/item/organize/move', {
      items: [
        {
          list: callJane.list,
          raw: callJane.raw,
          occurrence: callJane.occurrence,
          revision: callJane.revision,
        },
      ],
      date: '2031-04-11',
      requestId: '33333333-3333-4333-8333-333333333333',
    })
    const stateAfterMove = await readReminderState(stateDir, 'UTC')

    assert({
      given: 'expiring reminders undergoing Keep, Undo Keep, in-place text edit, and reschedule to tomorrow',
      should: 'reset on Keep, restore on Undo, preserve age on text edit, and clear stale age when rescheduled',
      actual: {
        keepStatus: keepRes.status,
        keepMessage: keptBody.message,
        soonBefore: passport.expiry?.soon,
        soonAfterKeep: afterKeep.expiry?.soon,
        soonAfterUndoKeep: afterUndoKeep.expiry?.soon,
        soonAfterRename: renamed.expiry?.soon,
        moveStatus: moveRes.status,
        staleKeyCleared: !('Call Jane Doe' in stateAfterMove.items),
      },
      expected: {
        keepStatus: 200,
        keepMessage: 'Kept for another 3 days',
        soonBefore: true,
        soonAfterKeep: false,
        soonAfterUndoKeep: true,
        soonAfterRename: true,
        moveStatus: 200,
        staleKeyCleared: true,
      },
    })
  })
})
