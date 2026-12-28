import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import type { CalendarEvent } from '#lib/calendar/event.ts'
import { calendarKeys, type CalendarSource } from '#lib/calendar/source.ts'
import { trashAgent } from '#service/handler/agents/remove.ts'
import { assert, test } from '#test'
import { broker } from './broker/dispatch.ts'
import { policy, recent, savePolicy } from './broker/state.ts'
import { AgentError, createAgentsHost } from './host.ts'
import type { Operation } from './runtime.ts'
import { pressRelations } from './types.ts'

test(
  {
    name: 'Calendar grants remain scoped through restart, concurrent revocation and registration replacement',
    ignore: process.platform !== 'darwin',
    timeout: 30000,
  },
  async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'sky-calendar-test-')))
    try {
      const owner = join(dir, 'runtime')
      const key = 'atlas'
      const roots = {
        DIR_SKY_LOCAL: join(owner, 'agents', key),
        DIR_BASE: join(dir, 'notes', 'agents', key),
        DIR_USER_DATA: join(dir, 'data', 'agents', key),
      }
      const config = { DIR_SKY_LOCAL: owner, TIMEZONE: 'UTC', agentRoots: () => roots }
      const info = {
        ...calendarKeys('google', 'one', 'trip'),
        account: 'jane@example.com',
        provider: 'Google',
        name: 'Travel',
        access: 'details' as const,
        role: 'owner',
        primary: true,
        timezone: 'UTC',
      }
      const event: CalendarEvent = {
        id: 'trip',
        title: 'Flight AB123',
        description: 'Boarding instructions',
        account: info.account,
        start: '2030-05-01T10:00:00Z',
        end: '2030-05-01T14:00:00Z',
        status: 'confirmed',
        allDay: false,
        eventType: 'default',
        attendees: [],
      }
      let online = true
      let discoveries = 0
      let reads = 0
      let revoke: (() => Promise<unknown>) | undefined
      const first: CalendarSource = {
        info,
        read: async () => {
          reads++
          return event
        },
        search: async () => {
          reads++
          await revoke?.()
          return [event]
        },
        busy: async () => [{ start: event.start, end: event.end }],
      }
      const second: CalendarSource = {
        ...first,
        info: {
          ...info,
          ...calendarKeys('google', 'two', 'trip'),
          account: 'sam@example.com',
          role: 'freeBusyReader',
          access: 'availability',
        },
      }
      const calendars = async () => {
        discoveries++
        if (!online) throw new Error('offline')
        return { sources: [first, second], warnings: [] }
      }
      const runtime = {
        calendars,
        findSmolvm: async () => '/mock/smolvm',
        lifecycle: () => ({
          status: async () => null,
          start: async (input: Operation) => ({ status: 'running' as const, id: 'test', input, owner: 1 }),
          wait: async () => {},
        }),
        machine: () => ({ inspect: async () => undefined, command: async () => '', install: async () => {} }),
        health: async () => null,
      }
      const host = createAgentsHost(config, runtime)
      const brief = { ...pressRelations, name: 'Atlas' }
      await host.create(brief)
      const registration = await host.withAgent(key, async (r) => r.registration)
      const binding = { owner, key, roots, registration, binary: '' }
      const connect = () =>
        broker(createAgentsHost(config, runtime), binding, undefined, undefined, undefined, undefined, calendars)
      const { request } = connect()
      const preview = { op: 'calendar.preview', timezone: 'UTC' }
      const list = { op: 'calendar', request: { op: 'calendar.list' } }
      const range = { from: '2030-05-01', through: '2030-05-01', timezone: 'UTC' }
      const search = { op: 'calendar', request: { op: 'calendar.search', ...range, query: 'private query' } }
      const exact = { op: 'calendar', request: { op: 'calendar.read', calendar: info.id, event: event.id } }
      assert({
        given: 'an agent without grants',
        should: 'leave discovery idle even during Heartbeat and reject forged writes',
        actual: [
          (await request(preview)).calendar,
          (await request(list)).ok,
          (await request({ op: 'calendar', request: { op: 'calendar.create' } })).ok,
          discoveries,
        ],
        expected: [undefined, false, false, 0],
      })
      const edit = { registration, connection: info.id, previous: null, access: 'availability' as const }
      const rejected = await host.workspace
        .calendars(key, { ...edit, connection: second.info.id, access: 'details' })
        .catch((e) => e instanceof AgentError)
      const [limited] = (await host.workspace.calendars(key, edit)).grants
      const busy = await request({ op: 'calendar', request: { op: 'calendar.availability', ...range } })
      const forbidden = await request({ op: 'calendar', request: { ...search.request, calendars: [second.info.id] } })
      assert({
        given: 'busy-only access through one connection',
        should: 'scope the directory, reject elevation and never fetch events',
        actual: [
          rejected,
          busy.calendar?.busy?.length,
          busy.calendar?.calendars.map((c) => c.id),
          forbidden.ok,
          (await request(exact)).ok,
          (await request(search)).calendar?.events,
          (await request(preview)).calendar,
          reads,
        ],
        expected: [true, 1, [info.id], false, false, [], undefined, 0],
      })
      const promote = { ...edit, previous: limited.id, access: 'details' as const }
      const [full] = (await host.workspace.calendars(key, promote)).grants
      const stale = await host.workspace.calendars(key, promote).catch((e) => e instanceof AgentError)
      const restarted = connect()
      const eventResult = await restarted.request(exact)
      const matches = await restarted.request(search)
      const upcoming = await restarted.request(preview)
      const activity = JSON.stringify(await recent(roots.DIR_SKY_LOCAL))
      assert({
        given: 'a fresh detail grant and an old browser tab',
        should: 'survive restart, reject stale edits and omit event bodies and queries from Activity',
        actual: [
          stale,
          eventResult.calendar?.event?.description,
          matches.calendar?.events?.length,
          Boolean(upcoming.calendar?.from),
          activity.includes('calendar.read'),
          activity.includes(event.title),
          activity.includes('Boarding instructions'),
          activity.includes('private query'),
        ],
        expected: [true, event.description, 1, true, true, false, false, false],
      })
      const local = roots.DIR_SKY_LOCAL
      const pause = async (paused: boolean) =>
        host.withAgent(key, async () => {
          const state = await policy(local, registration)
          state.settings.paused = paused
          state.version++
          await savePolicy(local, state)
        })
      await pause(true)
      const paused = await request(exact)
      await pause(false)
      revoke = async () => {
        online = false
        return host.workspace.calendars(key, { ...edit, previous: full.id, access: 'off' })
      }
      const revoked = await request(search)
      const remaining = await host.workspace.calendars(key)
      assert({
        given: 'paused access followed by revocation during an in-flight provider query',
        should: 'discard late results and allow offline revocation',
        actual: [
          paused.ok,
          revoked.ok,
          revoked.calendar,
          remaining.grants.length,
          remaining.warnings.length,
          (await request(exact)).ok,
        ],
        expected: [false, false, undefined, 0, 1, false],
      })
      online = true
      await host.workspace.calendars(key, edit)
      await host.remove(key, registration, (paths) => trashAgent(paths, join(dir, 'Trash')))
      const archived = await policy(join(dir, 'Trash', 'Sky agent - atlas', 'Runtime', key), registration, true)
      await host.create(brief)
      assert({
        given: 'an agent removed and recreated with the same name',
        should: 'clear recoverable grants and reject the retired broker',
        actual: [archived.calendars, (await host.workspace.calendars(key)).grants, (await request(list)).ok],
        expected: [[], [], false],
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)
