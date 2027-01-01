import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { Hono } from 'hono'
import { exists, readTextFile, writeTextFile } from '#shared/fs/mod.ts'
import ChatSession from '#shared/models/Chat/ChatSession/mod.ts'
import { chatAutosaveFilename, isThreadSnapshot, listChatAutosaves } from '#shared/models/Chat/ChatStore/autosave.ts'
import { loadResumeSession } from '#shared/models/Chat/ChatStore/mod.ts'
import {
  canonicalReadRefs,
  collapseMessageThreadRefs,
  readParties,
  saveChat,
} from '#shared/models/Chat/ChatStore/save.ts'
import ChatDocument from '#shared/models/Chat/document/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { holding } from '../../activity.ts'
import { interruptedOf } from './interrupted.ts'
import { createChatRoutes, type ChatRoutesOptions, type ThreadRestore } from './mod.ts'
import { readSession } from './readSession.ts'
import { chatHref, chatPathOf, readSavedChatView, updateSavedChatMetadata } from './savedChat.ts'
import { chatSourceLinks, sourceChatHref } from './sourceLinks.ts'

test('chatHref and chatPathOf map root chats, nested branches, and reply threads safely', () => {
  const root = 'time/2026/W05/01-27/actions/ai-chats/14-12_Atlas-Launch.md'
  const branch = 'time/2026/W05/01-27/actions/ai-chats/14-12_Atlas-Launch/15-00_Pricing Fallback.md'
  const thread = 'time/2026/W05/01-27/actions/ai-chats/14-12_Atlas-Launch/_threads/15-05_Draft.md'
  const meeting = 'time/2026/W05/01-27/actions/meetings/11-00_Sync.md'

  const base = '/tmp/notebook'
  const timeDir = '/tmp/notebook/time'

  assert({
    given: 'root, nested branch, reply thread, and non-chat paths',
    should: 'build /<day>/chats/<subpath> URLs for saved chats and reject unsafe slugs',
    actual: {
      rootHref: chatHref(root),
      branchHref: chatHref(branch),
      threadHref: chatHref(thread),
      meetingHref: chatHref(meeting),
      resolvedRoot: chatPathOf('2026-01-27', '14-12_Atlas-Launch', timeDir, base),
      resolvedBranch: chatPathOf('2026-01-27', '14-12_Atlas-Launch/15-00_Pricing Fallback', timeDir, base),
      resolvedThread: chatPathOf('2026-01-27', '14-12_Atlas-Launch/_threads/15-05_Draft', timeDir, base),
      rejectedTraversal: chatPathOf('2026-01-27', '../meetings/11-00_Sync', timeDir, base),
      rejectedApi: chatPathOf('2026-01-27', '_api', timeDir, base),
      rejectedDot: chatPathOf('2026-01-27', '.hidden', timeDir, base),
    },
    expected: {
      rootHref: '/2026-01-27/chats/14-12_Atlas-Launch',
      branchHref: '/2026-01-27/chats/14-12_Atlas-Launch/15-00_Pricing%20Fallback',
      threadHref: '/2026-01-27/chats/14-12_Atlas-Launch/_threads/15-05_Draft',
      meetingHref: null,
      resolvedRoot: root,
      resolvedBranch: branch,
      resolvedThread: thread,
      rejectedTraversal: null,
      rejectedApi: null,
      rejectedDot: null,
    },
  })
})

test('readSavedChatView and updateSavedChatMetadata read transcript/context and edit frontmatter in place', async () => {
  const baseDir = await mkdtemp(path.join(tmpdir(), 'sky-saved-chat-'))
  const timeDir = path.join(baseDir, 'time')
  const chatLogDir = path.join(baseDir, '.logs')
  await mkdir(timeDir, { recursive: true })

  const day = new PlainDate('2026-01-27')
  const start = new PlainDateTime('2026-01-27 14:12')
  const end = new PlainDateTime('2026-01-27 14:18')

  const saved = await saveChat({
    turns: [
      { role: 'user', content: 'Review Atlas launch status', when: '2026-01-27 14:12' },
      { role: 'assistant', content: 'Atlas is on track for Thursday.', when: '2026-01-27 14:12' },
    ],
    contextLog: [
      {
        turn: 1,
        queries: ['Atlas'],
        stats: { kept: 1, pruned: 0, excluded: 0, docTokens: 400, budget: 10000 },
        universe: [{ path: 'projects/Atlas/Roadmap.md', tokens: 400 }],
      },
    ],
    resume: null,
    timeDir,
    chatLogDir,
    day,
    startTime: start,
    endTime: end,
    autoTag: true,
    autoRel: true,
    writeSummary: true,
    enricher: {
      summarize: async () => 'Atlas Launch Status',
      chooseTags: async () => 'product/launch',
      chooseRel: async () => ['projects/Atlas'],
      writeSummary: async () => ({ title: 'Atlas Launch Status', text: '- Confirmed Atlas is on track.' }),
    },
  })

  const relPath = path.relative(baseDir, saved.path)
  const view = await readSavedChatView({ relPath, baseDir, chatLogDir })

  assert({
    given: 'a filed chat with summary, tags, rel, and context log',
    should: 'load full saved view including summarySection, tags, rel, turns, and historical context',
    actual: {
      title: view?.title,
      day: view?.day,
      summaryText: view?.summarySection?.text,
      turns: view?.turns.length,
      tags: view?.tags,
      rel: view?.rel,
      keptDocs: view?.context?.kept.map((doc) => doc.path),
      logLen: view?.context?.log.length,
    },
    expected: {
      title: 'Atlas Launch Status',
      day: '2026-01-27',
      summaryText: '- Confirmed Atlas is on track.',
      turns: 2,
      tags: ['product/launch'],
      rel: ['projects/Atlas'],
      keptDocs: ['projects/Atlas/Roadmap.md'],
      logLen: 1,
    },
  })

  // Update tags and rel directly without altering body
  const beforeBody = ChatDocument.fromMarkdown(await readTextFile(saved.path)).markdown
  const updated = await updateSavedChatMetadata({
    relPath,
    baseDir,
    tags: ['product/launch', 'release-management'],
    rel: ['projects/Atlas', 'Jane Doe'],
    expectedVersion: view!.version,
  })
  const afterRaw = await readTextFile(saved.path)
  const afterDoc = ChatDocument.fromMarkdown(afterRaw)

  assert({
    given: 'a direct metadata update on the saved chat',
    should: 'persist tags and rel to YAML frontmatter while keeping the conversation body verbatim',
    actual: {
      returnedTags: updated.tags,
      returnedRel: updated.rel,
      fileTags: [...afterDoc.tags],
      fileRel: [...afterDoc.rel],
      bodyUnchanged: afterDoc.markdown === beforeBody,
    },
    expected: {
      returnedTags: ['product/launch', 'release-management'],
      returnedRel: ['projects/Atlas', 'Jane Doe'],
      fileTags: ['product/launch', 'release-management'],
      fileRel: ['projects/Atlas', 'Jane Doe'],
      bodyUnchanged: true,
    },
  })
})

test('HTTP chat routes run live progressive enrichment, preserve manual edits, reconcile at save, and serve /chat/saved', async () => {
  const baseDir = await mkdtemp(path.join(tmpdir(), 'sky-chat-live-enrich-'))
  const timeDir = path.join(baseDir, 'time')
  const chatLogDir = path.join(baseDir, '.logs')
  const sourceLinks = chatSourceLinks(path.join(baseDir, '.source-links'))
  await mkdir(timeDir, { recursive: true })
  const meeting = 'time/2026/W05/01-27/actions/meetings/11-00_Sync.md'
  const meetingRef = '2026-01-27/actions/meetings/11-00_Sync'
  await mkdir(path.dirname(path.join(baseDir, meeting)), { recursive: true })
  await writeTextFile(path.join(baseDir, meeting), '---\nwho: Jane Doe\n---\n\n# Sync\n')
  const day = new PlainDate('2026-01-27')
  const start = new PlainDateTime('2026-01-27 14:12')

  let liveCalls = 0
  let liveNames: string[] = []
  let finalNames: string[] | undefined
  let resolveLive!: () => void
  const liveDone = new Promise<void>((r) => {
    resolveLive = r
  })

  const openSaved: NonNullable<ChatRoutesOptions['openSaved']> = async (chat) => {
    const abs = path.resolve(baseDir, chat)
    if (!(await exists(abs))) return null
    return { resume: await loadResumeSession(abs, { baseDir, chatLogDir }), startTime: start }
  }

  const options: ChatRoutesOptions = {
    timeDir,
    chatLogDir,
    sourceLinks,
    openSaved,
    settings: {
      defaultModel: 'fast',
      readingBudget: () => 10_000,
      choices: () => [{ name: 'fast', label: 'Fast', provider: 'Test', roles: ['Chat'], contextWindow: 20_000 }],
      resolve: (name) => ({ model: { model: {} as never }, profile: { model: name, preset: name } }),
    },
    liveEnrich: async (input) => {
      liveCalls++
      liveNames = await readParties(input.contextLog, input.baseDir, input)
      queueMicrotask(resolveLive)
      return {
        tags: ['product/launch', 'weak-live-tag'],
        rel: ['projects/Atlas', 'Weak Entity'],
      }
    },
    endDefaults: {
      autoTag: true,
      autoRel: true,
      writeSummary: true,
      enricher: {
        summarize: async () => 'Atlas Live Enrich',
        chooseTags: async () => 'product/launch; release-management',
        chooseRel: async ({ contextNames }) => {
          finalNames = contextNames
          return ['projects/Atlas', 'Sam Rivera']
        },
        writeSummary: async () => ({ title: 'Atlas Live Enrich', text: '- Reviewed Atlas rollout.' }),
      },
    },
    createSession: async (id, onEvent, _prefs, _ask, restore) =>
      new ChatSession({
        today: day,
        startTime: restore?.startTime ?? start,
        days: 1,
        baseDir,
        timeDir,
        chatLogDir,
        resume: restore?.resume ?? null,
        restore: restore?.resume ? undefined : restore?.state,
        model: { model: {} as never },
        profile: { model: 'fast', preset: 'fast' },
        producers: {
          produceInitialQuery: async () => ({ ok: true, value: { paths: [] } }),
          evolveQueries: async () => ({ ok: true, value: { queries: [], changed: false } }),
          executeQuery: async () => ({ ok: true, value: { paths: [] } }),
        },
        ambient: { today: { date: '2026-01-27', dayOfWeek: 'Tuesday' }, health: [], prices: [] },
        systemPrompt: async () => 'System',
        tools: async (hooks) => {
          hooks.onReadDocuments([meeting])
          return { tools: {}, toolApproval: {} }
        },
        approvalHandler: async () => ({ approved: false, reason: 'test' }),
        autosavePath: null,
        fetchContext: async () => [],
        invokeModel: async (args) => {
          const text = 'Sam approved the rollout.'
          const call = { toolName: 'read_image', toolCallId: 'image' }
          const output = {
            type: 'json',
            value: { success: true, dialogue: [{ sender: 'Sam Rivera', text: 'Approved.' }] },
          }
          args.sink.write(text)
          return {
            text,
            content: [],
            steps: [],
            responseMessages: [
              { role: 'assistant', content: [{ type: 'tool-call', ...call, input: {} }] },
              { role: 'tool', content: [{ type: 'tool-result', ...call, output }] },
              { role: 'assistant', content: text },
            ],
          }
        },
        now: async () => start,
        onSaved: async (saved) => {
          await sourceLinks.set(id, path.relative(baseDir, saved.path))
        },
        onEvent,
      }),
  }

  try {
    const app = new Hono()
    app.route('/chat', createChatRoutes(options))
    const id = 'live-enrich-1'

    // Pre-first-message manual tag addition via PATCH /chat/:id/metadata
    const pre = await app.request(`/chat/${id}/metadata`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tags: ['my-manual-tag'], rel: ['orgs/Northwind-Labs'] }),
    })
    assert({
      given: 'a manual tag and link added before the first message',
      should: 'persist in pending metadata and return immediately',
      actual: [pre.status, ((await pre.json()) as { tags: string[]; rel: string[] }).tags],
      expected: [200, ['my-manual-tag']],
    })

    // Send turn 1 -> triggers background progressive enrichment
    const msgRes = await app.request(`/chat/${id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Plan the Atlas rollout.', profile: 'fast', effort: 'default', saves: true }),
    })
    await msgRes.text()
    await liveDone
    // Allow microtasks after liveEnrich resolves to update thread state
    await new Promise((r) => setTimeout(r, 20))

    const liveMeta = (await (await app.request(`/chat/${id}/metadata`)).json()) as {
      tags: string[]
      rel: string[]
      enrichedTurn: number
    }

    // User manually removes 'product/launch' and adds 'kept-by-me'
    await app.request(`/chat/${id}/metadata`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tags: ['my-manual-tag', 'weak-live-tag', 'kept-by-me'],
        rel: ['orgs/Northwind-Labs', 'projects/Atlas', 'Weak Entity', meetingRef],
      }),
    })

    // Save & close -> final pass reconciles untouched 'weak-live-tag' and 'Weak Entity',
    // keeps manual 'my-manual-tag', 'kept-by-me', 'orgs/Northwind-Labs', and respects removal of 'product/launch'
    const endRes = await app.request(`/chat/${id}/end`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ save: true }),
    })
    const { saved } = (await endRes.json()) as { saved: { path: string } }
    const relPath = path.relative(baseDir, saved.path)

    // Source link redirects to dedicated /<day>/chats/<slug> view instead of Explorer
    const sourceRes = await app.request(sourceChatHref(id))
    // GET /chat/saved reads the saved chat without creating a live thread
    const savedRes = await app.request(`/chat/saved?path=${encodeURIComponent(relPath)}`)
    const savedView = (await savedRes.json()) as { tags: string[]; rel: string[]; title: string }
    // Live threads list stays empty after viewing /chat/saved
    const listAfterRead = (await (await app.request('/chat')).json()) as { threads: unknown[] }

    const names = ['Jane Doe', 'Sam Rivera']
    assert({
      given: 'an explicit meeting read and a screenshot sender with no background retrieval',
      should: 'let live and final enrichment resolve the same people without linking every participant',
      actual: { liveNames, finalNames },
      expected: { liveNames: names, finalNames: names },
    })
    assert({
      given: 'a live chat with progressive enrichment, manual edits, and final reasoning reconciliation',
      should:
        'merge live picks, drop untouched weak live picks at save, keep manual additions, honor removals, and serve the dedicated saved view',
      actual: {
        liveCalls,
        liveTags: liveMeta.tags,
        liveRel: liveMeta.rel,
        enrichedTurn: liveMeta.enrichedTurn,
        savedTags: savedView.tags,
        savedRel: savedView.rel,
        sourceRedirect: sourceRes.headers.get('location'),
        liveThreadsAfterViewingSaved: listAfterRead.threads.length,
      },
      expected: {
        liveCalls: 1,
        liveTags: ['my-manual-tag', 'product/launch', 'weak-live-tag'],
        liveRel: ['orgs/Northwind-Labs', 'projects/Atlas', 'Weak Entity', meetingRef],
        enrichedTurn: 1,
        savedTags: ['my-manual-tag', 'kept-by-me', 'release-management'],
        savedRel: ['orgs/Northwind-Labs', 'projects/Atlas', 'Sam Rivera', meetingRef],
        sourceRedirect: chatHref(relPath),
        liveThreadsAfterViewingSaved: 0,
      },
    })
  } finally {
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('live enrichment holds reloads while running, survives Sky restarts via snapshot worker, and resumes if interrupted', async () => {
  const baseDir = await mkdtemp(path.join(tmpdir(), 'sky-chat-restart-'))
  const timeDir = path.join(baseDir, 'time')
  const stateDir = path.join(baseDir, 'state')
  const chatLogDir = path.join(stateDir, 'logs')
  await mkdir(timeDir, { recursive: true })
  await mkdir(chatLogDir, { recursive: true })

  const day = new PlainDate('2026-01-27')
  const start = new PlainDateTime('2026-01-27 10:00')
  const snapshotPath = (id: string, at: PlainDateTime) => path.join(stateDir, chatAutosaveFilename(at, id))

  const buildApp = (opts: {
    liveEnrich: ChatRoutesOptions['liveEnrich']
    about?: () => Promise<readonly string[]>
  }) => {
    const snapshots = async (): Promise<ThreadRestore[]> => {
      const refs = (await listChatAutosaves(stateDir)).filter(isThreadSnapshot)
      const out: ThreadRestore[] = []
      for (const ref of refs) {
        const loaded = await readSession(ref.path, { baseDir, snapshot: true })
        const { state, interrupted } = interruptedOf(loaded.state)
        const host = loaded.recovery?.host
        out.push({
          id: ref.session,
          startTime: ref.startTime,
          state,
          attachments: loaded.attachments,
          parent: loaded.parent,
          interrupted,
          title: typeof host?.title === 'string' ? host.title : null,
          prefs: {
            profile: 'fast',
            saves: typeof host?.saves === 'boolean' ? host.saves : true,
            modelSettingsLocked: true,
          },
        })
      }
      return out
    }
    const routes: ChatRoutesOptions = {
      timeDir,
      chatLogDir,
      snapshotPath,
      snapshots,
      liveEnrich: opts.liveEnrich,
      settings: {
        defaultModel: 'fast',
        readingBudget: () => 8000,
        choices: () => [{ name: 'fast', label: 'Fast', provider: 'Test', roles: [] }],
        resolve: () => ({ model: { model: {} as never }, profile: { model: 'fast', preset: 'fast' } }),
      },
      createSession: async (id, onEvent, _prefs, _ask, restore) =>
        new ChatSession({
          today: day,
          startTime: restore?.startTime ?? start,
          days: 1,
          baseDir,
          timeDir,
          chatLogDir,
          resume: restore?.resume ?? null,
          restore: restore?.resume ? undefined : restore?.state,
          model: { model: {} as never },
          profile: { model: 'fast', preset: 'fast' },
          producers: {
            produceInitialQuery: async () => ({ ok: true, value: { paths: [] } }),
            evolveQueries: async () => ({ ok: true, value: { queries: [], changed: false } }),
            executeQuery: async () => ({ ok: true, value: { paths: [] } }),
          },
          ambient: { today: { date: '2026-01-27', dayOfWeek: 'Tuesday' }, health: [], prices: [] },
          systemPrompt: async () => 'System',
          tools: async () => ({ tools: {}, toolApproval: {} }),
          approvalHandler: async () => ({ approved: false, reason: 'test' }),
          autosavePath: snapshotPath(id, restore?.startTime ?? start),
          about: opts.about,
          fetchContext: async () => [],
          invokeModel: async (args) => {
            args.sink.write('Atlas reply.')
            return { text: '', content: [], steps: [], responseMessages: [] }
          },
          now: async () => start,
          onEvent,
        }),
    }
    const app = new Hono()
    app.route('/chat', createChatRoutes(routes))
    return app
  }

  try {
    // 1. Live enrichment holds 'chat enrichment' while running, snapshots on completion, and survives restart.
    let releaseEnrich!: () => void
    let startedEnrich!: () => void
    const enrichStarted = new Promise<void>((r) => {
      startedEnrich = r
    })
    const app1 = buildApp({
      about: async () => ['projects/Atlas'],
      liveEnrich: async () => {
        startedEnrich()
        await new Promise<void>((r) => {
          releaseEnrich = r
        })
        return { tags: ['product/launch', 'engineering/api'], rel: ['Jane Doe', 'orgs/Northwind-Labs'] }
      },
    })

    const id1 = 'survives-restart'
    const turn1 = await app1.request(`/chat/${id1}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Check Atlas with Jane Doe', profile: 'fast', saves: true }),
    })
    await turn1.text()
    await enrichStarted
    const heldDuringEnrich = holding().includes('chat enrichment')
    releaseEnrich()

    // Wait for enrichment + snapshot write to settle on app1
    let meta1 = (await (await app1.request(`/chat/${id1}/metadata`)).json()) as {
      tags: string[]
      rel: string[]
      enriching: boolean
      enrichedTurn: number
    }
    for (let i = 0; i < 40 && (meta1.enriching || meta1.enrichedTurn === 0); i++) {
      await Bun.sleep(20)
      meta1 = (await (await app1.request(`/chat/${id1}/metadata`)).json()) as typeof meta1
    }
    // User manually adds a link and removes a tag before restart
    await app1.request(`/chat/${id1}/metadata`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tags: ['product/launch', 'my-custom-tag'],
        rel: [...meta1.rel, 'Sam Rivera'],
      }),
    })
    const heldAfterEnrich = holding().includes('chat enrichment')

    // Simulate Sky restarting abruptly on a second thread whose enrichment never finished!
    let neverFinishStarted!: () => void
    let releaseStalled!: () => void
    const stalledStarted = new Promise<void>((r) => {
      neverFinishStarted = r
    })
    const appStalled = buildApp({
      about: async () => ['projects/Widget-V2'],
      liveEnrich: async () => {
        neverFinishStarted()
        await new Promise<void>((r) => {
          releaseStalled = r
        })
        return {}
      },
    })
    const id2 = 'interrupted-mid-enrich'
    const turn2 = await appStalled.request(`/chat/${id2}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Widget-V2 status', profile: 'fast', saves: true }),
    })
    await turn2.text()
    await stalledStarted
    // Give factualRel snapshot a tick to land before abrupt restart
    await Bun.sleep(30)

    // Boot a brand-new server instance (Sky restarted) pointing at the same stateDir!
    let resumedCalls = 0
    const appAfterRestart = buildApp({
      liveEnrich: async () => {
        resumedCalls++
        return { tags: ['resumed-tag'], rel: ['orgs/Northwind-Labs'] }
      },
    })

    // Thread 1 already finished turn 1 enrichment -> restored intact without re-running enrichment.
    const restored1 = (await (await appAfterRestart.request(`/chat/${id1}/metadata`)).json()) as {
      tags: string[]
      rel: string[]
      enrichedTurn: number
    }
    const restoredThread1 = (await (await appAfterRestart.request(`/chat/${id1}`)).json()) as {
      turns: unknown[]
      metadata: { tags: string[]; rel: string[] }
    }

    // Thread 2 was killed mid-enrichment -> factual link survived AND startup resumed model enrichment!
    let restored2 = (await (await appAfterRestart.request(`/chat/${id2}/metadata`)).json()) as {
      tags: string[]
      rel: string[]
      enriching: boolean
      enrichedTurn: number
    }
    for (let i = 0; i < 40 && (restored2.enriching || restored2.enrichedTurn === 0); i++) {
      await Bun.sleep(20)
      restored2 = (await (await appAfterRestart.request(`/chat/${id2}/metadata`)).json()) as typeof restored2
    }
    releaseStalled()

    assert({
      given: 'one chat whose enrichment finished before restart and one interrupted mid-enrichment',
      should:
        'hold graceful reloads during enrichment, preserve all enriched and manual tags/links across restart, and automatically resume interrupted enrichment',
      actual: {
        heldDuringEnrich,
        heldAfterEnrich,
        restored1Turns: restoredThread1.turns.length,
        restored1Tags: restored1.tags,
        restored1Rel: restored1.rel,
        restored1EnrichedTurn: restored1.enrichedTurn,
        restoredThread1Tags: restoredThread1.metadata.tags,
        resumedCalls,
        restored2Tags: restored2.tags,
        restored2Rel: restored2.rel,
        restored2EnrichedTurn: restored2.enrichedTurn,
      },
      expected: {
        heldDuringEnrich: true,
        heldAfterEnrich: false,
        restored1Turns: 2,
        restored1Tags: ['product/launch', 'my-custom-tag'],
        restored1Rel: ['projects/Atlas', 'Jane Doe', 'orgs/Northwind-Labs', 'Sam Rivera'],
        restored1EnrichedTurn: 1,
        restoredThread1Tags: ['product/launch', 'my-custom-tag'],
        resumedCalls: 1,
        restored2Tags: ['resumed-tag'],
        restored2Rel: ['projects/Widget-V2', 'orgs/Northwind-Labs'],
        restored2EnrichedTurn: 1,
      },
    })
  } finally {
    await rm(baseDir, { recursive: true, force: true })
  }
})

test('canonicalReadRefs resolves nested people/orgs/projects and collapseMessageThreadRefs deduplicates multi-day email threads', async () => {
  const baseDir = await mkdtemp(path.join(tmpdir(), 'sky-chat-canon-'))
  try {
    await mkdir(path.join(baseDir, 'people/2026/ja'), { recursive: true })
    await mkdir(path.join(baseDir, 'orgs'), { recursive: true })
    await mkdir(path.join(baseDir, 'projects/open/Atlas/_project'), { recursive: true })
    await mkdir(path.join(baseDir, 'time/2026/W04/01-20/actions/messages'), { recursive: true })
    await mkdir(path.join(baseDir, 'time/2026/W04/01-21/actions/messages'), { recursive: true })
    await mkdir(path.join(baseDir, 'time/2026/W04/01-22/actions/messages'), { recursive: true })

    await writeTextFile(path.join(baseDir, 'people/2026/ja/Jane-Doe.md'), '---\nname: Jane Doe\n---\n')
    await writeTextFile(path.join(baseDir, 'orgs/Northwind-Labs.md'), '---\nname: Northwind Labs\n---\n')
    await writeTextFile(path.join(baseDir, 'projects/open/Atlas/_project/overview.md'), '---\nname: Atlas\n---\n')
    const msg1 = 'time/2026/W04/01-20/actions/messages/10-00_email_Atlas-terms.md'
    const msg2 = 'time/2026/W04/01-21/actions/messages/11-00_email_Atlas-terms.md'
    const msgOther = 'time/2026/W04/01-22/actions/messages/09-00_email_Other-topic.md'
    await writeTextFile(
      path.join(baseDir, msg1),
      '---\nmedium: Email\nthreadId: thread-atlas-1\nsummary: Atlas terms\n---\n',
    )
    await writeTextFile(
      path.join(baseDir, msg2),
      '---\nmedium: Email\nthreadId: thread-atlas-1\nsummary: Atlas terms\n---\n',
    )
    await writeTextFile(
      path.join(baseDir, msgOther),
      '---\nmedium: Email\nthreadId: thread-other-2\nsummary: Other topic\n---\n',
    )

    const reads = await canonicalReadRefs(
      [
        'people/2026/ja/Jane-Doe.md',
        'orgs/Northwind-Labs.md',
        'projects/open/Atlas/_project/overview.md',
        msg1,
        msg2,
        msgOther,
      ],
      baseDir,
      '',
    )
    const collapsed = await collapseMessageThreadRefs(reads, baseDir)
    assert({
      given: 'explicit reads of nested person, org, project overview, and a multi-day email thread',
      should:
        'canonicalize people/orgs/projects to standard rel names and collapse multi-day email threads to the newest day',
      actual: { reads, collapsed },
      expected: {
        reads: [
          'Jane Doe',
          'Northwind Labs',
          'projects/Atlas',
          '2026-01-20/actions/messages/10-00_email_Atlas-terms',
          '2026-01-21/actions/messages/11-00_email_Atlas-terms',
          '2026-01-22/actions/messages/09-00_email_Other-topic',
        ],
        collapsed: [
          'Jane Doe',
          'Northwind Labs',
          'projects/Atlas',
          '2026-01-21/actions/messages/11-00_email_Atlas-terms',
          '2026-01-22/actions/messages/09-00_email_Other-topic',
        ],
      },
    })
  } finally {
    await rm(baseDir, { recursive: true, force: true })
  }
})
