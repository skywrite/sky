import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { readReminderState } from '#lib/nbfs/reminderState.ts'
import type {
  NeedsResponseClear,
  NeedsResponseHost,
  NeedsResponseItem,
  NeedsResponseList,
} from '#lib/needsResponse/mod.ts'
import { exists, makeTempDir } from '#shared/fs/mod.ts'
import { daySummaryPath } from '#shared/nbfs/daySummary.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { ItemCategory } from './category.ts'
import { createDayRoutes, type DayView } from './mod.ts'
import { needsResponseTaskText, type NeedsResponseMoveResult } from './needsResponseMove.ts'

const TODAY = new PlainDate('2031-03-17')
const SLACK_URL = 'https://example.slack.com/archives/C0000000000/p1700000000000000'
const GMAIL_URL = 'https://mail.google.com/mail/?authuser=sam%40example.com#all/t1'

function makeItem(overrides: Partial<NeedsResponseItem> = {}): NeedsResponseItem {
  return {
    id: 'Slack:T1:C1:1700000000.000000',
    version: 'v1',
    source: 'Slack',
    kind: 'dm',
    sender: 'Jane Doe',
    summary: 'Can you review the Q2 deck before Friday?',
    receivedAt: '2031-03-17T14:00:00Z',
    receivedLocal: '2031-03-17 14:00',
    ageHours: 1.5,
    points: 80,
    dropsInMinutes: 150,
    personScore: 400,
    priority: 80,
    href: SLACK_URL,
    ...overrides,
  }
}

function makeMockHost(initial: NeedsResponseItem[], options: { failDismiss?: boolean } = {}) {
  const active = new Map(initial.map((item) => [item.id, item]))
  const dismissed = new Map<string, { item: NeedsResponseItem; how: NeedsResponseClear }>()
  const log: string[] = []
  const list = (): NeedsResponseList => ({
    items: [...active.values()],
    lastScanAt: '2031-03-17T15:30:00Z',
    todayPoints: 0,
    weekPoints: 0,
  })
  const host: NeedsResponseHost = {
    list: async () => list(),
    missed: async () => [],
    addMissed: async () => null,
    scan: async () => ({
      scannedAt: '2031-03-17T15:30:00Z',
      capturesFound: 0,
      gmailThreadsChecked: 0,
      screened: 0,
      active: active.size,
      errors: [],
    }),
    dismiss: async (id, version, how = 'dismissed') => {
      if (options.failDismiss) throw new Error('Needs Response store unavailable')
      const item = active.get(id)
      if (item?.version === version) {
        active.delete(id)
        dismissed.set(id, { item, how })
        log.push(`dismiss:${how}:${id}:${version}`)
      }
      return list()
    },
    undismiss: async (id) => {
      const entry = dismissed.get(id)
      if (entry) {
        dismissed.delete(id)
        active.set(id, entry.item)
        log.push(`undismiss:${id}`)
      }
      return list()
    },
    score: async () => ({
      today: { points: 0, replies: 0, quick: 0 },
      week: { points: 0, replies: 0 },
      days: [],
      waits: [],
    }),
    moon: async () => null,
    openInApp: async () => {},
    refreshIfStale: () => {},
  }
  return { host, log, active, dismissed }
}

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

test('needsResponseTaskText() formats external links, saved captures, plain messages, and edge cases', () => {
  const base = '/notebook'
  const dayPath = path.join(base, 'time', dayFile(TODAY))
  const todayCapture = `time/${path.dirname(dayFile(TODAY))}/actions/messages/14-30_WhatsApp_Jane (notes).md`
  const yesterdayCapture = `time/${path.dirname(dayFile(TODAY.addDays(-1)))}/actions/messages/09-00_iMessage_Alex.md`

  assert({
    given: 'Slack DM, Slack channel, Gmail thread, and a large group chat with web URLs',
    should: 'build clean single-line text with trailing web URLs that Today renders as chips',
    actual: [
      needsResponseTaskText(makeItem(), { dayFilePath: dayPath, markdownBaseDir: base }).text,
      needsResponseTaskText(makeItem({ contextLabel: '#atlas', summary: 'Approve schema?\nNext line' }), {
        dayFilePath: dayPath,
        markdownBaseDir: base,
      }).text,
      needsResponseTaskText(makeItem({ source: 'Gmail', contextLabel: 'Q2 Budget', href: GMAIL_URL }), {
        dayFilePath: dayPath,
        markdownBaseDir: base,
      }).text,
      needsResponseTaskText(makeItem({ contextLabel: 'Alice, Bob, Charlie', summary: '' }), {
        dayFilePath: dayPath,
        markdownBaseDir: base,
      }).text,
    ],
    expected: [
      `Reply to Jane Doe: Can you review the Q2 deck before Friday? - ${SLACK_URL}`,
      `Reply to Jane Doe (#atlas): Approve schema? Next line - ${SLACK_URL}`,
      `Reply to Jane Doe (Q2 Budget): Can you review the Q2 deck before Friday? - ${GMAIL_URL}`,
      `Reply to Jane Doe (Group (3)) - ${SLACK_URL}`,
    ],
  })

  assert({
    given: 'saved captures without external URLs, a live Beeper message, a nameless sender, and path traversal',
    should: 'build encoded relative links for valid captures and safe text fallbacks otherwise',
    actual: [
      needsResponseTaskText(
        makeItem({
          source: 'WhatsApp',
          href: null,
          savedPath: todayCapture,
          summary: 'Check [draft] soon',
        }),
        { dayFilePath: dayPath, markdownBaseDir: base },
      ).text,
      needsResponseTaskText(
        makeItem({
          sender: 'Alex Chen',
          source: 'iMessage',
          href: null,
          savedPath: yesterdayCapture,
          summary: 'Dinner tonight?',
        }),
        { dayFilePath: dayPath, markdownBaseDir: base },
      ).text,
      needsResponseTaskText(
        makeItem({
          sender: 'Alex Chen',
          source: 'iMessage',
          href: null,
          savedPath: undefined,
          summary: 'Are we still on for 3pm?',
        }),
        { dayFilePath: dayPath, markdownBaseDir: base },
      ).text,
      needsResponseTaskText(
        makeItem({
          sender: '-',
          source: 'Slack',
          contextLabel: '#ops',
          href: null,
          savedPath: '../outside.md',
          summary: 'Deploy failed',
        }),
        { dayFilePath: dayPath, markdownBaseDir: base },
      ).text,
    ],
    expected: [
      '[Reply to Jane Doe: Check (draft) soon](actions/messages/14-30_WhatsApp_Jane%20%28notes%29.md)',
      '[Reply to Alex Chen: Dinner tonight?](../../W11/03-16/actions/messages/09-00_iMessage_Alex.md)',
      'Reply to Alex Chen on iMessage: Are we still on for 3pm?',
      'Reply on Slack (#ops): Deploy failed',
    ],
  })
})

test('move routes add To-dos and Reminders, auto-categorize To-dos only, clear as dismissed, and undo cleanly', async () => {
  const root = await makeTempDir({ prefix: 'sky-nr-move-' })
  try {
    const timeDir = path.join(root, 'time')
    const userDataDir = path.join(root, 'user-data')
    const file = path.join(timeDir, dayFile(TODAY))
    const captureRel = `time/${path.dirname(dayFile(TODAY))}/actions/messages/14-30_iMessage_Alex.md`
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(
      file,
      `---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Review Atlas brief\n\n## Personal Todos\n\n- Buy coffee beans\n\n## Reminders\n\n- Stretch at lunch\n`,
    )
    const initialMd = await readFile(file, 'utf8')

    const slackItem = makeItem()
    const personalItem = makeItem({
      id: 'Beeper:imessage:!chat-2',
      source: 'iMessage',
      sender: 'Alex Chen',
      summary: 'Dinner at 7 tonight?',
      href: null,
      openInApp: 'beeper',
      savedPath: captureRel,
    })
    const { host, log } = makeMockHost([slackItem, personalItem])
    const categorized: string[] = []
    const categorize = async (text: string): Promise<ItemCategory> => {
      categorized.push(text)
      return text.includes('Dinner') ? 'Personal' : 'Professional'
    }
    const app = createDayRoutes({
      markdownBaseDir: root,
      timeDir,
      today: () => TODAY,
      now: () => new ZonedDateTime({ date: TODAY.ymd, time: '15:30', timezone: 'UTC' }),
      files: { userDataDir, timeDir, markdownBaseDir: root },
      reminders: { stateDir: path.join(userDataDir, 'state') },
      needsResponse: host,
      categorizeItem: categorize,
    })

    // 1. Move Slack item to To-dos -> Professional Todos + dismissed (0 points) + idempotent retry + Undo.
    const req1 = randomUUID()
    const res1 = await app.request(
      '/needs-response/move',
      post({ id: slackItem.id, version: slackItem.version, kind: 'todos', requestId: req1 }),
    )
    const body1 = (await res1.json()) as NeedsResponseMoveResult
    const retry1 = await app.request(
      '/needs-response/move',
      post({ id: slackItem.id, version: slackItem.version, kind: 'todos', requestId: req1 }),
    )
    const retryBody1 = (await retry1.json()) as NeedsResponseMoveResult
    const afterMove1 = await readFile(file, 'utf8')

    assert({
      given: 'moving a Slack message to To-dos and retrying with the same requestId',
      should: 'categorize it as Professional, write it once, dismiss without points, and return fresh views',
      actual: [
        res1.status,
        retry1.status,
        body1.category,
        body1.message,
        body1.needsResponse.items.map((i) => i.id),
        retryBody1.undo,
        afterMove1.includes(`- Reply to Jane Doe: Can you review the Q2 deck before Friday? - ${SLACK_URL}`),
        body1.view.record.todos.filter((t) => t.category === 'Professional').length,
        log,
        categorized.length,
      ],
      expected: [
        200,
        200,
        'Professional',
        'Moved to Professional To-dos — Jane Doe',
        [personalItem.id],
        req1,
        true,
        2,
        [`dismiss:dismissed:${slackItem.id}:v1`],
        1,
      ],
    })

    // Undo restores exact file bytes and brings the item back into Needs Response.
    const undo1 = await app.request('/needs-response/move/undo', post({ id: req1 }))
    const undoBody1 = (await undo1.json()) as { view: DayView; needsResponse: NeedsResponseList }
    assert({
      given: 'undoing the move to To-dos',
      should: 'restore the exact day file and undismiss the conversation',
      actual: [undo1.status, await readFile(file, 'utf8'), undoBody1.needsResponse.items.map((i) => i.id), log.at(-1)],
      expected: [200, initialMd, [personalItem.id, slackItem.id], `undismiss:${slackItem.id}`],
    })

    // Reusing an undone requestId is refused.
    const reuse = await app.request(
      '/needs-response/move',
      post({ id: slackItem.id, version: slackItem.version, kind: 'todos', requestId: req1 }),
    )
    assert({
      given: 'reusing a requestId after undo',
      should: 'refuse with 409',
      actual: reuse.status,
      expected: 409,
    })

    // 2. Move personal iMessage to Personal To-dos, then make an unrelated edit, then Undo.
    const req2 = randomUUID()
    const res2 = await app.request(
      '/needs-response/move',
      post({ id: personalItem.id, version: personalItem.version, kind: 'todos', requestId: req2 }),
    )
    const body2 = (await res2.json()) as NeedsResponseMoveResult
    const afterPersonal = await readFile(file, 'utf8')
    await writeFile(file, afterPersonal.replace('- Buy coffee beans', '- Buy coffee beans\n- Call mom'))
    const undo2 = await app.request('/needs-response/move/undo', post({ id: req2 }))
    const afterUndo2 = await readFile(file, 'utf8')
    assert({
      given: 'a personal message moved to To-dos followed by an unrelated edit and Undo',
      should: 'link its saved capture under Personal Todos and remove only the moved line on Undo',
      actual: [
        res2.status,
        body2.category,
        afterPersonal.includes('- [Reply to Alex Chen: Dinner at 7 tonight?](actions/messages/14-30_iMessage_Alex.md)'),
        undo2.status,
        afterUndo2.includes('- Call mom'),
        afterUndo2.includes('Dinner at 7 tonight?'),
      ],
      expected: [200, 'Personal', true, 200, true, false],
    })

    // 3. Move to Reminders skips categorizer and records reminder expiry creation time.
    const countBeforeReminder = categorized.length
    const req3 = randomUUID()
    const res3 = await app.request(
      '/needs-response/move',
      post({ id: slackItem.id, version: slackItem.version, kind: 'reminders', requestId: req3 }),
    )
    const body3 = (await res3.json()) as NeedsResponseMoveResult
    const reminderState = await readReminderState(path.join(userDataDir, 'state'))
    assert({
      given: 'moving a message to Reminders',
      should: 'skip categorization, add under Reminders, record reminder expiry metadata, and dismiss',
      actual: [
        res3.status,
        body3.message,
        categorized.length === countBeforeReminder,
        body3.view.record.reminders.some((r) => r.text.includes('Can you review the Q2 deck before Friday?')),
        Object.keys(reminderState.items).some((key) => key.includes('Reply to Jane Doe')),
      ],
      expected: [200, 'Moved to Reminders — Jane Doe', true, true, true],
    })

    // Undo refuses cleanly if the moved reminder was edited on the day.
    const edited = (await readFile(file, 'utf8')).replace('Can you review the Q2 deck before Friday?', 'Edited wording')
    await writeFile(file, edited)
    const blockedUndo = await app.request('/needs-response/move/undo', post({ id: req3 }))
    assert({
      given: 'undoing after the moved item was edited on the day',
      should: 'refuse with 409 without touching the day or Needs Response',
      actual: [blockedUndo.status, (await host.list()).items.some((i) => i.id === slackItem.id)],
      expected: [409, false],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('move routes handle repeats, duplicates, summarized days, missing day files, failures, and CSRF guards', async () => {
  const root = await makeTempDir({ prefix: 'sky-nr-move-edge-' })
  try {
    const timeDir = path.join(root, 'time')
    const userDataDir = path.join(root, 'user-data')
    const primary = makeItem({ id: 'Slack:T1:C1:2', version: 'v2', summary: 'Follow up on lease' })
    const repeat = makeItem({ id: 'Slack:T1:C1:1', version: 'v1', summary: 'Can you approve the lease?' })
    const { host, log } = makeMockHost([primary, repeat])
    const app = createDayRoutes({
      markdownBaseDir: root,
      timeDir,
      today: () => TODAY,
      now: () => new ZonedDateTime({ date: TODAY.ymd, time: '15:30', timezone: 'UTC' }),
      files: { userDataDir, timeDir, markdownBaseDir: root },
      needsResponse: host,
      // Categorizer throws -> must fall back cleanly to Professional.
      categorizeItem: async () => {
        throw new Error('offline')
      },
    })

    // CSRF and validation checks.
    const crossOrigin = await app.request(
      '/needs-response/move',
      post(
        { id: primary.id, version: primary.version, kind: 'todos', requestId: randomUUID() },
        { 'sec-fetch-site': 'cross-site' },
      ),
    )
    const badKind = await app.request(
      '/needs-response/move',
      post({ id: primary.id, version: primary.version, kind: 'complete', requestId: randomUUID() }),
    )
    const staleVersion = await app.request(
      '/needs-response/move',
      post({ id: primary.id, version: 'old', kind: 'todos', requestId: randomUUID() }),
    )
    const expiredUndo = await app.request('/needs-response/move/undo', post({ id: randomUUID() }))
    assert({
      given: 'cross-site, invalid kind, stale version, and expired undo requests',
      should: 'return 403, 400, 409, and 404 without creating a day file',
      actual: [
        crossOrigin.status,
        badKind.status,
        staleVersion.status,
        expiredUndo.status,
        await exists(path.join(timeDir, dayFile(TODAY))),
      ],
      expected: [403, 400, 409, 404, false],
    })

    // Moving onto a missing day file creates it, falls back to Professional, clears repeats, and Undo removes the file.
    const reqId = randomUUID()
    const created = await app.request(
      '/needs-response/move',
      post({
        id: primary.id,
        version: primary.version,
        kind: 'todos',
        requestId: reqId,
        repeats: [{ id: repeat.id, version: repeat.version }],
      }),
    )
    const createdBody = (await created.json()) as NeedsResponseMoveResult
    const dayPath = path.join(timeDir, dayFile(TODAY))
    const existsAfterMove = await exists(dayPath)
    const undone = await app.request('/needs-response/move/undo', post({ id: reqId }))
    const existsAfterUndo = await exists(dayPath)
    assert({
      given: 'moving a grouped message onto an unstarted day when categorization is offline, then undoing',
      should: 'create the day file, fall back to Professional, clear repeats, and remove the file on Undo',
      actual: [
        created.status,
        createdBody.category,
        createdBody.needsResponse.items.length,
        existsAfterMove,
        undone.status,
        existsAfterUndo,
        (await host.list()).items.length,
        log,
      ],
      expected: [
        200,
        'Professional',
        0,
        true,
        200,
        false,
        2,
        [
          `dismiss:dismissed:${primary.id}:v2`,
          `dismiss:dismissed:${repeat.id}:v1`,
          `undismiss:${primary.id}`,
          `undismiss:${repeat.id}`,
        ],
      ],
    })

    // Duplicate refusal leaves Needs Response untouched.
    await mkdir(path.dirname(dayPath), { recursive: true })
    await writeFile(
      dayPath,
      `---\nstarted: 08:00\ntz: UTC\n---\n\n## Reminders\n\n- Reply to Jane Doe: Follow up on lease - ${SLACK_URL}\n`,
    )
    const duplicate = await app.request(
      '/needs-response/move',
      post({ id: primary.id, version: primary.version, kind: 'reminders', requestId: randomUUID() }),
    )
    const dupBody = (await duplicate.json()) as { error: string }

    // Summarized day refusal leaves Needs Response untouched.
    await writeFile(daySummaryPath(dayPath), '# Summary\n')
    const summarized = await app.request(
      '/needs-response/move',
      post({ id: primary.id, version: primary.version, kind: 'todos', requestId: randomUUID() }),
    )
    assert({
      given: 'a duplicate reminder and a summarized day',
      should: 'refuse both with 409, explain clearly, and keep the item in Needs Response',
      actual: [
        duplicate.status,
        dupBody.error.includes('Already in Reminders'),
        summarized.status,
        (await host.list()).items.some((i) => i.id === primary.id),
      ],
      expected: [409, true, 409, true],
    })

    // Rollback day file write if host.dismiss fails.
    await rm(daySummaryPath(dayPath))
    const failing = makeMockHost([primary], { failDismiss: true })
    const failingApp = createDayRoutes({
      markdownBaseDir: root,
      timeDir,
      today: () => TODAY,
      files: { userDataDir, timeDir, markdownBaseDir: root },
      needsResponse: failing.host,
      categorizeItem: async () => 'Professional',
    })
    const beforeFail = await readFile(dayPath, 'utf8')
    const failedMove = await failingApp.request(
      '/needs-response/move',
      post({ id: primary.id, version: primary.version, kind: 'todos', requestId: randomUUID() }),
    )
    assert({
      given: 'a failure while dismissing from Needs Response after writing the day file',
      should: 'roll back the day file write cleanly',
      actual: [failedMove.status, await readFile(dayPath, 'utf8')],
      expected: [500, beforeFail],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
