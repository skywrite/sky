import * as path from 'node:path'
import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { AgentChat, AgentMessage, AssignmentCommand, AssignmentReport } from '#lib/agents/assignments.ts'
import { initiativeStatus } from '#lib/agents/autonomy.ts'
import { activityQuery } from '#lib/agents/broker/activity.ts'
import { ownerCommand } from '#lib/agents/broker/protocol.ts'
import { sessionRef } from '#lib/agents/builderSession.ts'
import { characterRequest } from '#lib/agents/character.ts'
import { chatStreamType, type ChatObserver } from '#lib/agents/chatStream.ts'
import { documentBytes } from '#lib/agents/document.ts'
import { folderCommand, selections } from '#lib/agents/folders/protocol.ts'
import {
  AgentError,
  agentBrief,
  profileEdit,
  profileVersion,
  portraitPreview,
  type AgentsHost,
} from '#lib/agents/host.ts'
import { Access } from '#lib/agents/inference/manager.ts'
import { interviewRequest } from '#lib/agents/interview.ts'
import { lessonCommand } from '#lib/agents/lessons.ts'
import { updateAnswer, updateReview } from '#lib/agents/maintenance/review.ts'
import type { Idea } from '#lib/agents/outcomes.ts'
import { productReport, productReview } from '#lib/agents/productReview.ts'
import { repositoryAction } from '#lib/agents/repositories.ts'
import { planSchema } from '#lib/agents/resources.ts'
import { softwareCommand } from '#lib/agents/software/policy.ts'
import { agentKey, selfKey } from '#lib/agents/types.ts'
import type { AssignmentHost } from '#lib/agents/work/handoff.ts'
import { WorkPolicy } from '#lib/agents/workPolicy.ts'
import { calendarEdit } from '#lib/calendar/protocol.ts'
import type { DictationNames } from '#lib/dictation/names.ts'
import { AgentAppDetail, AgentAppsReport, AppSlug, compileAppPayload } from '#lib/views/apps.ts'
import { compileView } from '#lib/views/compile.ts'
import { Id, WorkstreamError } from '#lib/workstreams/types.ts'
import { logAIError } from '#shared/ai/errorLog.ts'
import { hold } from '../../activity.ts'
import { trashFile } from '../attachments/keep.ts'
import type { AutomationsRoutesOptions } from '../automations/mod.ts'
import { createDictationRoutes } from '../day/dictation.ts'
import { guestAssignments } from './assignments.ts'
import { agentRequest, chatRequest, chatImage, chatView, updateRequest, waitingForApp } from './bridge.ts'
import { browserHandoffRoutes } from './browserHandoff.ts'
import { guestChat } from './chat.ts'
import { streamReply } from './chatStream.ts'
import { codexRoutes, ownerJson } from './codex.ts'
import { previewDocument } from './document.ts'
import { heartbeatRoutes } from './heartbeat.ts'
import { trashAgent } from './remove.ts'
import { requestRoutes } from './requests.ts'
import { builderSessions } from './sessions.ts'
import { guestWorkspacePhotos, publishedView, workspacePreviews } from './workspacePhotos.ts'

// Older owner installations validate a strict protocol. Only include live feedback controls when requested.
export function compatibleProgress(report: AssignmentReport, query: Record<string, string>) {
  if (query.appTargets !== '1') {
    for (const item of report.items) delete item.requestApp
    if (report.selected) {
      delete report.selected.requestApp
      if (report.selected.preview) delete report.selected.preview.app
    }
  }
  if (query.workspacePhotos !== '1') {
    if (report.selected?.view) delete report.selected.view.workspacePhotos
    if (report.selected?.preview?.view) delete report.selected.preview.view.workspacePhotos
  }
  if (query.requestIdentity !== '1') {
    for (const item of [...report.items, ...(report.selected ? [report.selected] : [])]) {
      delete item.invitationRevision
      delete item.investigation
      delete item.apps
    }
  }
  if (query.requestTimes !== '1') {
    for (const item of report.items) delete item.requestAtUTC
    if (report.selected) delete report.selected.requestAtUTC
  }
  if (query.capacity !== '1') {
    for (const item of report.items) {
      delete item.dailyLimit
      delete item.feedbackStatus
    }
    if (report.selected) {
      delete report.selected.dailyLimit
      delete report.selected.feedbackStatus
      delete report.selected.acceptsViewAnswer
    }
  }
  if (query.views !== '1') {
    for (const item of report.items) delete item.hasView
    if (report.selected) {
      delete report.selected.hasView
      delete report.selected.view
      if (report.selected.preview) delete report.selected.preview.view
    }
  }
  if (query.schedule !== '1') {
    for (const item of report.items) delete item.scheduleNote
    if (report.selected) delete report.selected.scheduleNote
  }
  if (query.actions !== '1') {
    for (const item of report.items) delete item.continuingActions
    if (report.selected) delete report.selected.continuingActions
  }
  if (query.categories !== '1') {
    for (const item of report.items) delete item.requestCategory
    if (report.selected) {
      delete report.selected.requestCategory
      if (report.selected.preview) delete report.selected.preview.category
    }
  }
  if (query.visibility !== '1') {
    for (const item of report.items) {
      delete item.awaitingGoAhead
      delete item.hasOpenInvitation
      delete item.openQuestion
    }
    if (report.selected) {
      const selected = report.selected
      delete selected.hasOpenInvitation
      delete selected.openQuestion
      delete selected.todos
      delete selected.attemptCount
      delete selected.runStartedAt
      delete selected.verificationReasons
    }
  }
  if (query.decisions !== '1' && report.selected) {
    const selected = report.selected
    delete selected.policy
    delete selected.awaitingGoAhead
    delete selected.invitations
    delete selected.choices
    delete selected.products
    if (selected.preview?.report && selected.preview.report.length > 12000) delete selected.preview.report
  }
  // A legacy owner has no read-only completed state other than approved or paused.
  if (query.completion !== '1') {
    for (const item of [...report.items, report.selected]) {
      if (item?.status !== 'completed') continue
      item.status = 'paused'
      item.summary = 'Completed and verified. Update Sky to see the completed status.'
    }
  }
  if (query.progress === '1') {
    const preview = report.selected?.preview
    if (preview && query.reports !== '1') {
      delete preview.report
      if (preview.question && preview.question.length > 400) delete preview.question
    }
    return
  }
  for (const item of report.items) delete item.resumeAt
  if (!report.selected) return
  delete report.selected.steeringRevision
  delete report.selected.preview
  delete report.selected.resumeAt
}

// The brief is sufficient to start. Sharing a model connection and spending require separate settings.
const creation = agentBrief.extend({
  session: sessionRef.optional(),
  setup: z
    .strictObject({
      workPolicy: WorkPolicy.optional(),
      folders: selections.optional(),
      plan: planSchema.optional(),
      harness: z.enum(['pi', 'codex']).optional(),
      codexModel: z.string().min(1).max(160).optional(),
      codingModel: z.string().min(1).max(160).optional(),
      useForReasoning: z.boolean().optional(),
      portrait: z.boolean().optional(),
      appearance: z.string().trim().min(1).max(160).optional(),
      models: Access.partial({ enabled: true }).optional(),
    })
    .optional(),
})
export function createAgentRoutes(
  host: AgentsHost,
  sessionDir: string,
  removal: { trashDir: string; removeAgent: (key: string, move: () => Promise<void>) => Promise<void> },
  assignments?: AssignmentHost,
  ideas: () => Idea[] = () => [],
  dictation?: DictationNames,
  automations?: AutomationsRoutesOptions,
  gateway?: import('../views/appGateway.ts').AppGateway,
) {
  const servers = gateway?.guest
  const app = new Hono()
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ message: error.message }, error.status)
    if (error instanceof AgentError || error instanceof WorkstreamError) return c.json({ message: error.message }, 409)
    return c.json({ message: 'Could not access the agent files. Check the local Sky directories and try again.' }, 500)
  })
  const ownerOnly: MiddlewareHandler = async (c, next) => {
    if (host.identity()) return c.json({ message: 'Only the owner’s Sky can create or manage agents.' }, 403)
    host.requireOwner()
    await next()
  }
  app.post(
    '/document',
    ownerOnly,
    bodyLimit({
      maxSize: documentBytes + 4096,
      onError: (c) => c.json({ message: 'Choose a document up to 8 MB or paste the relevant section.' }, 413),
    }),
    async (c) => {
      const files = (await c.req.formData().catch(() => null))?.getAll('file')
      if (files?.length !== 1 || !(files[0] instanceof File))
        return c.json({ message: 'Choose one document to preview.' }, 400)
      return c.json(await previewDocument(files[0]), 200, { 'Cache-Control': 'private, no-store' })
    },
  )
  app.post(
    '/:key/profile',
    ownerOnly,
    bodyLimit({
      maxSize: 12 * 1024 * 1024,
      onError: (c) => c.json({ message: 'Choose a smaller photo. The current profile is unchanged.' }, 413),
    }),
    async (c) => {
      if (!host.workspace) return c.notFound()
      const edit = profileEdit.safeParse(await c.req.json().catch(() => null))
      if (!edit.success)
        return c.json({ message: 'Check the name, role, photo size and resource limits. No changes were saved.' }, 400)
      if (edit.data.action === 'harness' && !ownerJson(c))
        return c.json({ message: 'Choose the coding harness from the owner’s Sky.' }, 403)
      return c.json(
        await host.workspace.edit(c.req.param('key'), edit.data, (source) => trashFile(source, removal.trashDir)),
      )
    },
  )
  const standardLimit = bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) => c.json({ message: 'This request exceeds 64 KB. Shorten the text and retry.' }, 413),
  })
  app.post('/folders/pick', ownerOnly, standardLimit, async (c) => {
    if (!host.workspace) return c.notFound()
    if (!c.req.header('content-type')?.startsWith('application/json'))
      return c.json({ message: 'Choose a folder in Resources.' }, 400)
    return c.json({ selection: await host.workspace.pickFolder() }, 200, { 'Cache-Control': 'private, no-store' })
  })
  app.on(['GET', 'POST'], '/:key/calendars', ownerOnly, standardLimit, async (c) => {
    if (!host.workspace) return c.notFound()
    const key = c.req.param('key')
    c.header('Cache-Control', 'private, no-store')
    if (c.req.method === 'GET') return c.json(await host.workspace.calendars(key))
    const edit = calendarEdit.safeParse(await c.req.json().catch(() => null))
    if (!c.req.header('content-type')?.startsWith('application/json') || !edit.success)
      return c.json({ message: 'Check the selected calendar and permission. No access changed.' }, 400)
    const { grants } = await host.workspace.calendars(key, edit.data)
    return c.json({ grants })
  })
  app.on(['GET', 'POST'], '/:key/folders', ownerOnly, standardLimit, async (c) => {
    if (!host.workspace) return c.notFound()
    const key = c.req.param('key')
    c.header('Cache-Control', 'private, no-store')
    if (c.req.method === 'GET') return c.json(await host.workspace.folders(key))
    const edit = folderCommand.safeParse(await c.req.json().catch(() => null))
    if (!c.req.header('content-type')?.startsWith('application/json') || !edit.success)
      return c.json({ message: 'Check the folder name and permissions. No access changed.' }, 400)
    return c.json(await host.workspace.folders(key, edit.data))
  })
  app.on(['GET', 'POST'], '/:key/lessons', ownerOnly, standardLimit, async (c) => {
    if (!host.workspace) return c.notFound()
    const key = c.req.param('key')
    c.header('Cache-Control', 'private, no-store')
    if (c.req.method === 'GET') return c.json(await host.workspace.lessons(key))
    const origin = c.req.header('origin')
    if (
      !c.req.header('content-type')?.startsWith('application/json') ||
      (origin && origin !== new URL(c.req.url).origin)
    )
      return c.json({ message: 'Submit changes from the owner’s Sky.' }, 403)
    const parsed = lessonCommand.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json({ message: 'Enter a lesson up to 400 characters and refresh before saving.' }, 400)
    return c.json(await host.workspace.lessons(key, parsed.data))
  })
  const sessions = builderSessions(sessionDir, removal.trashDir)
  app.use('/builder/*', ownerOnly, async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  app.route('/builder/sessions', sessions.routes)
  const chatLimit = bodyLimit({
    maxSize: 448 * 1024,
    onError: (c) =>
      c.json({ message: 'The message is too large. Shorten the message or attach a smaller document.' }, 413),
  })
  app.use('*', (c, next) => (c.req.path.endsWith('/chat') ? chatLimit : standardLimit)(c, next))
  app.route('/', browserHandoffRoutes(host, ownerOnly))
  app.route('/codex', codexRoutes(ownerOnly))
  app.on('POST', ['/dictation', '/dictation/names'], ownerOnly)
  app.route('/', createDictationRoutes(null, undefined, dictation))
  app.route('/', requestRoutes(host, ownerOnly))
  app.route('/', heartbeatRoutes(host, assignments, automations))
  app.on(['GET', 'POST'], '/:key/repositories', ownerOnly, async (c) => {
    if (!host.workspace) return c.notFound()
    c.header('Cache-Control', 'no-store')
    const key = c.req.param('key')
    if (c.req.method === 'GET') return c.json(await host.workspace.repositories(key))
    const input = repositoryAction.safeParse(await c.req.json().catch(() => null))
    if (!input.success)
      return c.json({ message: 'Check the GitHub owner/repository, title and review. No changes were made.' }, 400)
    const release = hold('agent repository')
    try {
      return c.json(await host.workspace.repositories(key, input.data))
    } finally {
      release()
    }
  })
  app.get('/:key/usage', ownerOnly, async (c) => {
    if (!host.workspace) return c.notFound()
    return c.json(await host.workspace.sample(c.req.param('key')), 200, { 'Cache-Control': 'no-store' })
  })
  app.post('/:key/preview', ownerOnly, async (c) => {
    if (!host.workspace) return c.notFound()
    const input = portraitPreview.safeParse(await c.req.json().catch(() => null))
    if (!input.success)
      return c.json({ message: 'Enter a name, role and up to 160 characters for the photo description.' }, 400)
    return c.json({ photo: await host.workspace.preview(c.req.param('key'), input.data) }, 200, {
      'Cache-Control': 'no-store',
    })
  })
  app.post('/prepare', ownerOnly, async (c) => {
    await host.prepare()
    return c.json({ ok: true }, 202)
  })
  app.get('/ideas', ownerOnly, (c) => c.json(ideas(), 200, { 'Cache-Control': 'private, no-store' }))
  app.post('/identity', ownerOnly, async (c) => {
    const input = characterRequest.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ message: 'Check the role, responsibility and personality in the brief.' }, 400)
    const { suggestCharacters } = await import('./character.ts')
    try {
      return c.json(await suggestCharacters(input.data, c.req.raw.signal), 200, {
        'Cache-Control': 'private, no-store',
      })
    } catch {
      return c.json({ message: 'Sky couldn’t suggest a name and photo. Edit them or retry with Regenerate.' }, 503)
    }
  })
  app.post('/guidance', ownerOnly, async (c) => {
    const input = interviewRequest.safeParse(await c.req.json().catch(() => null))
    if (!input.success)
      return c.json({ message: 'Check your description and shorten any long answers, then retry.' }, 400)
    const { tailor, interviewFailure } = await import('./tailor.ts')
    try {
      return c.json(await tailor(input.data, c.req.raw.signal), 200, { 'Cache-Control': 'private, no-store' })
    } catch (error) {
      const failure = interviewFailure(error)
      if (!c.req.raw.signal.aborted) await logAIError({ source: 'agents:builder', ...failure })
      return c.json({ message: failure.message }, 503, { 'Cache-Control': 'private, no-store' })
    }
  })
  app.get('/', ownerOnly, async (c) => {
    const report = await host.list()
    const agents = await Promise.all(
      report.agents.map(async (agent) => {
        const fallback = await host.broker?.fallback?.(agent.key, agent.registration)
        return fallback ? { ...agent, fallback } : agent
      }),
    )
    return c.json({ ...report, agents }, 200, { 'Cache-Control': 'no-store' })
  })
  app.post('/accounts/detach', ownerOnly, async (c) => {
    const input = z.strictObject({ id: z.uuid() }).safeParse(await c.req.json().catch(() => null))
    if (!input.success || !host.broker || !c.req.header('content-type')?.startsWith('application/json'))
      return c.json({ message: 'Refresh the list of agent accounts first.' }, 400)
    await host.broker.detach(input.data.id)
    return c.json({ ok: true })
  })
  app.get('/accounts', ownerOnly, async (c) =>
    c.json((await host.broker?.accounts()) ?? [], 200, { 'Cache-Control': 'private, no-store' }),
  )
  app.get('/:key/activity', ownerOnly, async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!host.broker) return c.json({ message: 'Open Activity on the owner’s Mac to inspect this agent.' }, 503)
    const parsed = activityQuery.safeParse(c.req.query())
    if (!parsed.success) return c.json({ message: 'Check your Activity filters or clear them and try again.' }, 400)
    return c.json(await host.broker.activity(c.req.param('key'), parsed.data, c.req.raw.signal))
  })
  app.on(['GET', 'POST'], '/:key/broker', ownerOnly, async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!host.broker)
      return c.json({ message: 'Account and browser management requires the owner’s Sky on macOS.' }, 503)
    const key = c.req.param('key')
    if (c.req.method === 'GET') {
      const cursor = z.uuid().optional().safeParse(c.req.query('before'))
      if (!cursor.success) return c.json({ message: 'Refresh Activity to load earlier events.' }, 400)
      return c.json(await host.broker.profile(key, undefined, cursor.data))
    }
    const origin = c.req.header('origin')
    if (
      !c.req.header('content-type')?.startsWith('application/json') ||
      (origin && origin !== new URL(c.req.url).origin)
    )
      return c.json({ message: 'Submit changes from the owner’s Sky.' }, 403)
    const parsed = ownerCommand.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json({ message: 'Check the selected account, sites, destinations and request limits.' }, 400)
    try {
      const report = await host.broker.profile(key, parsed.data)
      if (parsed.data.action === 'audit' && c.req.query('receipt') === '1') return c.json({ audited: report.audited })
      return c.json(report)
    } catch (error) {
      if (error instanceof AgentError) throw error
      return c.json(
        { message: 'Could not confirm this action. Check the connection and Activity before trying again.' },
        502,
      )
    }
  })
  app.on(['GET', 'POST'], '/:key/software', ownerOnly, async (c) => {
    if (!host.software) return c.json({ message: 'Software management needs the owner’s Sky on macOS.' }, 503)
    const key = c.req.param('key')
    c.header('Cache-Control', 'private, no-store')
    if (c.req.method === 'GET') {
      const report = await host.software.profile(key)
      if (gateway?.using(key, report.registration))
        report.waitingForApp = await waitingForApp(host, key, report.registration).catch(() => undefined)
      return c.json(report)
    }
    const parsed = softwareCommand.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Invalid software request. Refresh the profile and retry.' }, 400)
    return c.json(await host.software.profile(key, parsed.data))
  })
  app.on(['GET', 'POST'], '/:key/inference', async (c) => {
    if (host.identity() || !host.inference) return c.notFound()
    const key = c.req.param('key')
    c.header('Cache-Control', 'no-store')
    if (c.req.method === 'GET')
      return c.json(await host.inference.settings(key, undefined, c.req.header('x-sky-check-codex') === '1'))
    const grant = Access.safeParse(await c.req.json().catch(() => null))
    if (!grant.success)
      return c.json(
        {
          message: grant.error.issues.some((i) => i.path[0] === 'openRouterMaxPrice')
            ? 'Choose an OpenRouter price between $0 and $1,000 per million tokens or leave it blank.'
            : 'Leave daily limits blank for unlimited use, or choose 1–10,000 requests and 0–100 images.',
        },
        400,
      )
    return c.json(await host.inference.settings(key, grant.data))
  })
  app.on(['GET', 'POST'], '/:key/chat', async (c) => {
    c.header('Cache-Control', 'no-store')
    const key = c.req.param('key')
    const cursor = AgentMessage.shape.requestId.optional().safeParse(c.req.query('before'))
    if (!cursor.success) return c.json({ message: 'Choose a valid message.' }, 400)
    let input: AgentMessage | undefined
    if (c.req.method === 'POST') {
      const parsed = AgentMessage.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success)
        return c.json(
          { message: 'Send a message of up to 12,000 characters and check the work you’re replying to.' },
          400,
        )
      input = parsed.data
    }
    const identity = host.identity()
    if (key !== selfKey) {
      if (input?.app) return c.json({ message: 'Send feedback from the app you reviewed.' }, 400)
      if (identity) return c.json({ message: 'Agents cannot message another notebook.' }, 403)
      if (input && c.req.header('accept') === chatStreamType)
        return streamReply(key, input.requestId, (observe) => chatRequest(host, key, input, cursor.data, observe))
      return c.json(await chatRequest(host, key, input, cursor.data))
    }
    if (!identity || !assignments) return c.notFound()
    const agent = identity.folder ?? agentKey(identity.name)
    const documents = c.req.query('documents') === '1'
    if (!input && c.req.query('check') === '1')
      return c.json({ protocol: 1, agent, items: [], turns: [], ...(documents && { acceptsDocuments: true }) })
    const chat = guestChat(assignments)
    const respond = async (observe?: ChatObserver) => {
      const report = input
        ? await chat.send(agent, input, observe)
        : await chat.report(agent, cursor.data, c.req.query('latestImage') === '1')
      // Older owners parse a strict turn schema.
      if (documents) report.acceptsDocuments = true
      else for (const turn of report.turns) delete turn.documentName
      if (c.req.query('views') !== '1') {
        for (const turn of report.turns) {
          delete turn.view
          delete turn.savedApp
        }
      }
      compatibleProgress(report, c.req.query())
      return AgentChat.parse(report)
    }
    if (input && c.req.header('accept') === chatStreamType) return streamReply(agent, input.requestId, respond)
    return c.json(await respond())
  })
  app.get('/:key/chat/:id/image', async (c) => {
    const { key, id } = c.req.param()
    if (!AgentMessage.shape.requestId.safeParse(id).success) return c.notFound()
    const identity = host.identity()
    if (identity && key !== selfKey) return c.notFound()
    const bytes =
      key === selfKey
        ? identity && assignments && (await guestChat(assignments).image(id))
        : await chatImage(host, key, id)
    if (!bytes) return c.notFound()
    return c.body(bytes, 200, {
      'content-type': 'image/png',
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    })
  })
  app.get('/:key/chat/:id/view', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('Cross-Origin-Resource-Policy', 'same-origin')
    c.header('X-Content-Type-Options', 'nosniff')
    const { key, id } = c.req.param()
    if (!AgentMessage.shape.requestId.safeParse(id).success) return c.notFound()
    const identity = host.identity()
    if (key === selfKey) {
      if (!identity || !assignments) return c.notFound()
      const view = await guestChat(assignments).view(id)
      if (!view) return c.notFound()
      const agent = identity.folder ?? agentKey(identity.name)
      return c.json({ protocol: 1, agent, view })
    }
    if (identity) return c.notFound()
    host.requireOwner()
    const view = await chatView(host, key, id)
    if (!view) return c.notFound()
    const resolvePhoto = host.workspace
      ? (folder: string, photoPath: string) => host.workspace!.reportPhoto(key, folder, photoPath)
      : undefined
    const compiled = await compileAppPayload(
      {
        title: view.title ?? 'Interactive View',
        code: view.code,
        data: view.data,
        photos: view.photos,
      },
      resolvePhoto,
    )
    if (!compiled.ok) return c.json({ message: compiled.error }, 422)
    return c.json(compiled.payload)
  })
  app.get('/_self/workspace-photos', async (c) => {
    const identity = host.identity()
    if (!identity || !assignments) return c.notFound()
    c.header('Cache-Control', 'private, no-store')
    const result = await guestWorkspacePhotos(assignments, identity.folder ?? agentKey(identity.name), c.req.query())
    return result ? c.json(result) : c.notFound()
  })
  app.get('/_self/apps', async (c) => {
    const identity = host.identity()
    if (!identity || !assignments) return c.notFound()
    c.header('Cache-Control', 'no-store')
    const agent = identity.folder ?? agentKey(identity.name)
    return c.json(AgentAppsReport.parse({ protocol: 1, agent, apps: (await servers?.list()) ?? [] }))
  })
  app.get('/_self/app-update', async (c) => {
    const identity = host.identity()
    if (!identity || !servers) return c.notFound()
    c.header('Cache-Control', 'no-store')
    return c.json({ agent: identity.folder ?? agentKey(identity.name), title: await servers.waitingForUpdate() })
  })
  app.get('/_self/apps/:slug', async (c) => {
    const identity = host.identity()
    if (!identity || !assignments) return c.notFound()
    c.header('Cache-Control', 'no-store')
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.notFound()
    const agent = identity.folder ?? agentKey(identity.name)
    const server = await servers?.get(slug.data)
    if (!server) return c.notFound()
    const pending = servers?.pending(slug.data)
    if (pending) c.header('X-Sky-Pending-Release', pending)
    return c.json(AgentAppDetail.parse({ protocol: 1, agent, app: server }))
  })
  app.get('/_self/maintenance', async (c) => {
    const identity = host.identity()
    if (!identity || !host.maintenance) return c.notFound()
    c.header('Cache-Control', 'no-store')
    return c.json(await host.maintenance(identity.folder ?? agentKey(identity.name)))
  })
  app.on(['GET', 'POST'], '/:key/maintenance/:id', async (c) => {
    c.header('Cache-Control', 'no-store')
    const key = c.req.param('key')
    const id = updateReview.shape.id.safeParse(c.req.param('id'))
    if (!id.success) return c.json({ message: 'Choose a valid maintenance report.' }, 400)
    const origin = c.req.header('origin')
    if (
      c.req.method === 'POST' &&
      (!c.req.header('content-type')?.startsWith('application/json') ||
        (origin && origin !== new URL(c.req.url).origin) ||
        c.req.header('sec-fetch-site') === 'cross-site')
    )
      return c.json({ message: 'Send your answer from the agent’s Profile in Sky.' }, 403)
    const input = c.req.method === 'POST' ? updateAnswer.safeParse(await c.req.json().catch(() => null)) : undefined
    if (input && !input.success)
      return c.json({ message: 'Review this question and give an answer of up to 1,200 characters.' }, 400)
    const identity = host.identity()
    if (key !== selfKey) {
      if (identity) return c.notFound()
      return c.json(await updateRequest(host, key, id.data, input?.data))
    }
    if (!identity || !host.reviewUpdate) return c.notFound()
    const report = await host.reviewUpdate(identity.folder ?? agentKey(identity.name), id.data, input?.data)
    if (!report) return c.json({ message: 'The update or question changed. Review the latest report.' }, 409)
    return c.json(updateReview.parse(report))
  })
  // Resolve a card on the current report. The browser cannot supply file names or arbitrary guest URLs.
  app.get('/:key/assignments/photo', ownerOnly, async (c) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('Cross-Origin-Resource-Policy', 'same-origin')
    c.header('X-Content-Type-Options', 'nosniff')
    const key = c.req.param('key')
    const query = z
      .strictObject({
        id: Id,
        revision: z.string().regex(/^[a-f0-9]{64}$/),
        index: z.string().regex(/^\d{1,3}$/),
        source: z.literal('view').optional(),
      })
      .safeParse(c.req.query())
    if (key === selfKey || !query.success) return c.notFound()
    const { id, revision, index } = query.data
    const { selected } = await agentRequest(host, key, undefined, id, revision)
    if (selected?.id !== id) return c.notFound()
    let photo: { folder: string; path: string } | undefined
    if (query.data.source === 'view') {
      const view = publishedView(selected, revision)
      photo = view?.photos?.[Number(index)]
      const ref = view?.workspacePhotos?.[Number(index) - (view.photos?.length ?? 0)]
      if (!photo && ref) {
        const result = await workspacePreviews(host, key, { id, revision, photo: ref.id }, [ref])
        const src = result[ref.id]?.src
        if (!src) return c.notFound()
        return c.body(Buffer.from(src.slice(src.indexOf(',') + 1), 'base64'), 200, { 'Content-Type': 'image/jpeg' })
      }
    } else {
      const report = productReport(selected.revision === revision ? { ...selected, preview: undefined } : selected)
      if (report.revision !== revision) return c.notFound()
      const product = (report.preview && selected.products ? selected.products : productReview(report.text))?.[
        Number(index)
      ]
      if (product?.photo) photo = { folder: product.folder, path: product.photo }
    }
    if (!photo || !host.workspace) return c.notFound()
    const bytes = await host.workspace.reportPhoto(key, photo.folder, photo.path).catch(() => undefined)
    if (!bytes) return c.notFound()
    return c.body(bytes, 200, { 'Content-Type': 'image/jpeg' })
  })
  // Compile an assignment's interactive React view on the host and attach only validated photos.
  app.get('/:key/assignments/view', ownerOnly, async (c) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('Cross-Origin-Resource-Policy', 'same-origin')
    c.header('X-Content-Type-Options', 'nosniff')
    const key = c.req.param('key')
    const query = z.strictObject({ id: Id, revision: z.string().regex(/^[a-f0-9]{64}$/) }).safeParse(c.req.query())
    if (key === selfKey || !query.success) return c.notFound()
    const { id, revision } = query.data
    const { selected } = await agentRequest(host, key, undefined, id, revision)
    if (selected?.id !== id) return c.notFound()
    const view = publishedView(selected, revision)
    if (!view) return c.notFound()
    const compiled = await compileView(view.code)
    if (!compiled.ok) return c.json({ message: compiled.error }, 422)
    let data: Record<string, unknown> = {}
    if (view.data) {
      try {
        const parsed = JSON.parse(view.data) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>
        } else {
          data = { value: parsed }
        }
      } catch {
        return c.json({ message: 'View data is not valid JSON.' }, 422)
      }
    }
    const photos = await workspacePreviews(host, key, { id, revision }, view.workspacePhotos)
    if (view.photos?.length && host.workspace) {
      await Promise.all(
        view.photos.map(async (ref) => {
          const bytes = await host.workspace!.reportPhoto(key, ref.folder, ref.path).catch(() => undefined)
          if (!bytes) return
          photos[ref.id] = {
            src: `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`,
            ...(ref.alt && { alt: ref.alt }),
          }
        }),
      )
    }
    return c.json({ compiled: compiled.compiled, data, photos, ...(view.title && { title: view.title }) })
  })
  app.on(['GET', 'POST'], '/:key/assignments', async (c) => {
    c.header('Cache-Control', 'no-store')
    const key = c.req.param('key')
    const selected = Id.optional().safeParse(c.req.query('id'))
    if (!selected.success) return c.json({ message: 'Choose a valid assignment.' }, 400)
    const sample = z
      .string()
      .regex(/^(?:[a-f0-9]{64}|final)$/)
      .optional()
      .safeParse(c.req.query('sample'))
    if (!sample.success) return c.json({ message: 'Choose a valid update.' }, 400)
    let command: AssignmentCommand | undefined
    if (c.req.method === 'POST') {
      const parsed = AssignmentCommand.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success)
        return c.json({ message: 'Check the title, brief, due date or review details and retry.' }, 400)
      command = parsed.data
    }
    const identity = host.identity()
    if (key !== selfKey) {
      if (identity) return c.json({ message: 'Agents cannot delegate to another notebook.' }, 403)
      return c.json(await agentRequest(host, key, command, selected.data, sample.data))
    }
    if (!identity || !assignments) return c.notFound()
    const agent = identity.folder ?? agentKey(identity.name)
    if (!command && c.req.query('check') === '1') return c.json({ protocol: 1, agent, items: [] })
    const guest = guestAssignments(assignments)
    if (!command && c.req.query('history') === '1')
      return c.json(
        AssignmentReport.parse({ protocol: 1, agent, items: [], requestHistory: await guest.requestHistory() }),
      )
    const report = command
      ? await guest.submit(agent, command)
      : await guest.report(agent, selected.data, false, sample.data)
    if (!command && !selected.data && c.req.query('initiative') === '1' && host.heartbeat) {
      try {
        const job = await host.heartbeat()
        report.heartbeat = job && AssignmentReport.shape.heartbeat.safeParse(job.name).data
        report.initiative = await initiativeStatus(assignments.store, identity, job, !report.items.length)
      } catch {
        report.initiative = 'Could not read Heartbeat. Open Automations in the agent’s notebook to inspect it.'
      }
    }
    compatibleProgress(report, c.req.query())
    return c.json(AssignmentReport.parse(report))
  })
  app.get('/:key/portrait', async (c) => {
    const key = c.req.param('key')
    if (host.identity() && key !== selfKey) return c.notFound()
    const bytes = await host.portrait(key)
    if (!bytes) return c.notFound()
    return c.body(bytes, 200, {
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-cache',
    })
  })
  app.post('/', ownerOnly, async (c) => {
    const parsed = creation.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      const setupError = parsed.error.issues.some((issue) => issue.path[0] === 'setup')
      return c.json(
        {
          message: parsed.error.issues.some((issue) => issue.path[1] === 'folders')
            ? 'Review the linked folders in Settings & Access and try again.'
            : parsed.error.issues.some((issue) => issue.path[1] === 'appearance')
              ? 'Use up to 160 characters for the profile photo description.'
              : parsed.error.issues.some((issue) => issue.path[1] === 'plan')
                ? 'Check the virtual machine sizes and assignment limits in Settings & Access.'
                : setupError
                  ? 'Check the model limits. Leave them blank for unlimited use, or allow 1–10,000 requests and 0–100 images a day.'
                  : 'Check the agent name and complete the role, success criteria and personality.',
        },
        400,
      )
    }
    const { setup, session, ...brief } = parsed.data
    if (setup?.harness === 'codex' && !ownerJson(c))
      return c.json({ message: 'Choose Codex from the owner’s Sky.' }, 403)
    if ((setup?.models || setup?.harness === 'codex') && !host.inference)
      return c.json(
        {
          message: 'Shared models are unavailable on this host. Choose separate connections or restart Sky and retry.',
        },
        409,
      )
    const create = async (photo?: Buffer) => {
      const release = hold('agent creation')
      try {
        const { key, waitForSetup } = await host.create(brief, setup, photo)
        // Return 202 immediately, but keep the progress endpoint available even
        // when the user leaves the page or the final transcript write fails.
        void waitForSetup().then(release, release)
        return { key }
      } catch (error) {
        release()
        throw error
      }
    }
    return c.json(session ? await sessions.complete(session, brief, create) : await create(), 202)
  })
  app.delete('/:key', ownerOnly, async (c) => {
    const key = c.req.param('key')
    const input = z
      .strictObject({ registration: z.string().min(1).max(128) })
      .safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ message: 'Refresh the agent profile and confirm deletion again.' }, 400)
    await host.remove(key, input.data.registration, async (roots) => {
      host.inference?.disconnect(key)
      host.software?.disconnect(key)
      host.broker?.disconnect(key)
      await removal.removeAgent(key, () => trashAgent(roots, removal.trashDir))
    })
    return c.json({ key })
  })
  app.post('/:key/:action', ownerOnly, async (c) => {
    const { key, action } = c.req.param()
    if (action === 'restart') {
      const version = profileVersion.safeParse(await c.req.json().catch(() => null))
      if (!version.success) return c.json({ message: 'Refresh the agent and confirm the restart again.' }, 400)
      await host.control(key, action, version.data)
    } else {
      if (action !== 'start' && action !== 'stop') return c.json({ message: 'Choose start, stop or restart.' }, 400)
      await host.control(key, action)
    }
    if (action !== 'start') host.broker?.disconnect(key)
    return c.json({ key }, 202)
  })
  return app
}
