import * as path from 'node:path'
import { z } from 'zod'
import { AgentTurn, ChatHandoff, type AgentChat, type AgentMessage } from '#lib/agents/assignments.ts'
import { chatEvidence } from '#lib/agents/chatEvidence.ts'
import type { ChatObserver } from '#lib/agents/chatStream.ts'
import { agentDocument } from '#lib/agents/document.ts'
import { AgentError } from '#lib/agents/host.ts'
import { imageJob, imageId, imageStatus, readImage, reserveImage } from '#lib/agents/image.ts'
import { formatLessonsPrompt, readAgentLessons } from '#lib/agents/lessons.ts'
import { terminalGuest } from '#lib/agents/terminal/mod.ts'
import { replyToOwner } from '#lib/agents/work/ai.ts'
import type { AssignmentHost } from '#lib/agents/work/handoff.ts'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { OutboxError } from '#lib/outbox/types.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import { decisionText } from '#lib/views/decisions.ts'
import { workstreamIdentityTime } from '#lib/workstreams/identities.ts'
import { workstreamNow } from '#lib/workstreams/store.ts'
import { Id } from '#lib/workstreams/types.ts'
import { guestAssignments } from './assignments.ts'

const Entry = z.strictObject({
  digest: z.string(),
  turn: AgentTurn,
  document: agentDocument.optional(),
  pending: ChatHandoff.optional(),
  appReceipt: z.literal(true).optional(),
  appFeedback: z.literal(true).optional(),
  followUp: z.literal(true).optional(),
  answered: z.literal(true).optional(),
  // An explicitly discussed assignment can stay on screen without logging a new handoff.
  discussed: Id.optional(),
  broker: z.literal(true).optional(),
  image: z
    .strictObject({
      id: z.string().regex(imageId),
      prompt: z.string().max(6000),
      reference: z.string().regex(imageId).optional(),
    })
    .optional(),
})
type Entry = z.infer<typeof Entry>

function completed(entries: Entry[]) {
  return entries.filter((entry) => !entry.pending && !entry.appReceipt).map((entry) => entry.turn)
}

function page(turns: AgentTurn[], before?: string) {
  const end = before ? turns.findIndex((turn) => turn.requestId === before) : turns.length
  if (end < 0) throw new AgentError('That message is missing. Refresh the chat to see the latest messages.')
  const slice = turns.slice(Math.max(0, end - 20), end)
  return { turns: slice, before: end > slice.length ? slice[0].requestId : undefined }
}

/** One direct conversation in the guest. The guest owns both the session and its action receipts. */
export function guestChat(host: AssignmentHost) {
  const { store, now = workstreamNow } = host
  const work = guestAssignments(host)
  const apps = createAppsStore(path.join(store.stateDir, 'apps'))
  const file = path.join(store.stateDir, 'agent-chat.json')

  async function load() {
    await store.initialize()
    const data = await readOptional(file)
    return data ? z.array(Entry).parse(JSON.parse(data)) : []
  }

  async function report(agent: string, before?: string, includeLatestImage = false): Promise<AgentChat> {
    const entries = await load()
    const turns = completed(entries)
    const last = entries.findLast((entry) => !entry.pending && !entry.appReceipt)
    const latest = last?.turn.workId ?? last?.discussed
    const current = page(turns, before)
    // A picture can be older than the newest 20 turns. Check at most one additional file,
    // without bringing its conversation or private render prompt into the report.
    const olderImage =
      includeLatestImage && !before && current.before && !current.turns.some((turn) => turn.image)
        ? turns.findLast((turn) => turn.image)
        : undefined
    await Promise.all(
      (olderImage ? [...current.turns, olderImage] : current.turns).map(async (turn) => {
        if (!turn.image) return
        const id = entries.find((entry) => entry.turn === turn)?.image?.id
        turn.image.status = id
          ? await imageStatus(store.contentRoot, id, turn.requestId).catch(() => 'failed' as const)
          : 'failed'
      }),
    )
    // Removing an old assignment must not make the conversation inaccessible.
    return {
      ...(await work.report(agent, latest, true)),
      ...current,
      ...(olderImage?.image?.status === 'ready' && {
        latestImage: { requestId: olderImage.requestId, title: olderImage.image.title },
      }),
    }
  }

  async function prepare(
    agent: string,
    input: AgentMessage,
    entries: Entry[],
    digest: string,
    observe?: ChatObserver,
  ): Promise<Entry> {
    const { requestId, text, replyTo } = input
    if (input.app) {
      if (input.document || replyTo || input.asFeedback || input.viewAnswer || text.length > 4000)
        throw new AgentError('Send only the selections shown in the app.')
      const item = 'item' in input.app ? input.app.item : undefined
      if (item && decisionText(item) !== text) throw new AgentError('The choice changed. Check this item and retry.')
      const app = await apps.get(input.app.slug)
      // An item event is a historical fact accepted by the parent against the displayed revision.
      // It stays scoped to the same work across updates. Free-form drafts require the current revision.
      const matches = 'workId' in input.app ? app?.work?.id === input.app.workId : app?.revision === input.app.revision
      if (!app?.work || !matches || app.ownerKey !== agent || app.source !== 'agent')
        throw new AgentError('The app changed. Refresh it and review your selections before sending again.')
      return {
        digest,
        appFeedback: true,
        ...(item && { appReceipt: true as const }),
        turn: {
          requestId,
          text,
          at: now(),
          question: app.title,
          reply: 'I saved your feedback for ' + app.title + '.',
        },
        pending: {
          action: 'steer',
          id: app.work.id,
          app: app.slug,
          item,
          revision: input.app.revision,
          feedback: text,
        },
      }
    }
    const turns = completed(entries)
    const recent = turns.slice(-8)
    // Bound follow-up context to the latest attachment in the current chat window.
    const previousFile = input.document
      ? undefined
      : entries.findLast((entry) => entry.document && recent.includes(entry.turn))
    const previous = entries.findLast((entry) => entry.image)
    const reference =
      previous?.image && (await imageStatus(store.contentRoot, previous.image.id, previous.turn.requestId)) === 'ready'
        ? previous.image
        : undefined
    // History can explain a reference. Only an explicit, versioned target can receive a command.
    const selected = replyTo ? await work.details(replyTo.id, replyTo.revision) : undefined
    if (replyTo && selected?.revision !== replyTo.revision && selected?.steeringRevision !== replyTo.revision)
      throw new AgentError('The work changed. Check the latest version before replying again.')
    const canSteer = !!replyTo && replyTo.revision === selected?.steeringRevision
    function steer(reply: string): Entry {
      if (!canSteer || !selected?.steeringRevision)
        throw new AgentError(
          'The assignment is no longer in progress. Check the latest update in Work before replying.',
        )
      if (input.document) throw new AgentError('Send feedback as text. The attachment was not added to the assignment.')
      if (text.length > 4000) throw new AgentError('Shorten your feedback to 4,000 characters and resend.')
      return {
        digest,
        turn: {
          requestId,
          text,
          at: now(),
          reply,
          question:
            selected.preview && [selected.preview.summary, selected.preview.question].filter(Boolean).join('\n\n'),
        },
        pending: {
          action: 'steer',
          id: selected.id,
          revision: selected.steeringRevision,
          feedback: text,
          ...(input.asFeedback && input.viewAnswer && { viewAnswer: true }),
        },
      }
    }
    if (input.asFeedback) {
      if (replyTo?.revision !== selected?.steeringRevision)
        throw new AgentError('Review the latest feedback request in Work.')
      return steer('I’ve saved your feedback with this result.')
    }
    observe?.({ type: 'activity', activity: 'reading' })
    const signal = AbortSignal.timeout(165_000)
    const inspect = chatEvidence(store, work, turns)
    const profile = await work.profile()
    const profileName = profile.match(/^name:\s*"([^"]+)"/m)?.[1] ?? agent
    const sharedDocuments = await store.sharedSources(text)
    const lessons = formatLessonsPrompt(await readAgentLessons(store.notebookRoot).catch(() => []))
    let reserved: Entry | undefined
    const result = await replyToOwner(
      {
        profile,
        today: store.today(),
        currentWork: await inspect({ source: 'work' }, signal),
        previousImage: reference ? { title: previous?.turn.image?.title, prompt: reference.prompt } : undefined,
        attachedDocument: input.document,
        conversation: recent.map(({ text, question, requestId }, i) => ({
          ...(previousFile?.turn.requestId === requestId && {
            attachedDocument: previousFile.document,
          }),
          number: i + 1,
          // The actual turns are restored in the session. This is only an index for selecting verbatim sources.
          ownerExcerpt: text.slice(0, 600),
          question,
        })),
        work: selected && {
          title: selected.title,
          status: selected.status,
          summary: selected.summary,
          preview: selected.preview,
          awaitingGoAhead: selected.awaitingGoAhead,
          canSteer,
          resumeAtUTC: selected.resumeAt,
          due: selected.due,
          ...(replyTo && { brief: selected.brief, feedback: selected.feedback, draft: selected.draft }),
        },
        ...(sharedDocuments.length ? { sharedDocuments } : {}),
        ...(lessons ? { lessons } : {}),
        message: text,
      },
      signal,
      sharedDocuments.length && store.readShared
        ? async (id, version, offset) =>
            sharedDocuments.some((d) => d.id === id && d.version === version)
              ? store.readShared?.(id, version, offset)
              : undefined
        : undefined,
      {
        store,
        turns,
        inspect,
        observe,
        now: now(),
        apps,
        owner: { key: agent, name: profileName },
        direct:
          host.heartbeat && !input.document && !replyTo && !input.viewAnswer
            ? {
                heartbeat: host.heartbeat,
                // Reserve before a direct tool can change anything. On interruption the same request can only
                // read this receipt, and the next turn can reconcile the journal with the original message.
                started: async () => {
                  const reservation: Entry = {
                    digest,
                    followUp: true,
                    turn: {
                      requestId,
                      text,
                      at: now(),
                      reply:
                        'I saved your request, but the turn was interrupted. I’ll check what finished before continuing.',
                    },
                  }
                  await atomicWrite(file, JSON.stringify([...entries, reservation]), { sync: true })
                  reserved = reservation
                },
              }
            : undefined,
      },
    ).catch(() => {
      // The tool may have completed even if the reply was interrupted. Never ask for another dispatch.
      if (reserved) return undefined
      throw new AgentError(
        'The agent could not reply. Check shared model access and limits in Profile, or connect its Reasoning model in the agent’s notebook. Then resend.',
      )
    })
    if (!result) return reserved!
    const turn: AgentTurn = {
      requestId,
      text,
      at: now(),
      reply: result.reply,
      ...(result.view && { view: result.view }),
    }
    if (result.intent === 'broker') {
      if (!terminalGuest() || input.document || input.replyTo)
        return {
          digest,
          turn: {
            ...turn,
            reply: 'Use a separate message without attachments in a managed agent VM. No action was taken.',
          },
        }
      return {
        digest,
        turn: { ...turn, reply: 'Broker action unconfirmed. Check Activity before retrying.' },
        broker: true,
      }
    }
    if (result.intent === 'reply')
      return {
        digest,
        turn,
        discussed: replyTo?.id,
        ...(result.followUp ? { followUp: true as const } : { answered: true as const }),
      }
    if (result.intent === 'image' || result.intent === 'edit-image') {
      if (input.document)
        throw new AgentError('Send your image request separately from the document. No image was generated.')
      if (!result.imagePrompt || !result.title)
        throw new AgentError('Give the agent a subject and visual direction for the image and try again.')
      if (result.intent === 'edit-image' && !reference)
        throw new AgentError('There is no finished image to edit. Wait for one to finish or request a new image.')
      const id = await reserveImage(store.contentRoot, result.title, host.identityTime?.() ?? workstreamIdentityTime())
      turn.image = { title: result.title, status: 'creating' }
      return {
        digest,
        turn,
        image: {
          id,
          prompt: result.imagePrompt,
          reference: result.intent === 'edit-image' ? reference?.id : undefined,
        },
      }
    }
    if (result.intent === 'steer' && result.updateApp) {
      const { slug, workId, revision } = result.updateApp
      if (replyTo && replyTo.id !== workId)
        throw new AgentError(
          'This app belongs to different work. Send the requested change in Chat without another work item selected.',
        )
      if (input.document || text.length > 4000)
        throw new AgentError('Send app changes as text up to 4,000 characters. The app was left unchanged.')
      // Bind the verbatim request to the publication seen in this turn. The guest revalidates the target at handoff.
      return { digest, turn, pending: { action: 'steer', app: slug, id: workId, revision, feedback: text } }
    }
    if (result.intent === 'steer' || (result.intent === 'revise' && canSteer)) return steer(result.reply)
    if (result.intent === 'revise') {
      if (!selected || !replyTo || !['review', 'waiting', 'completed'].includes(selected.status))
        throw new AgentError('No draft is waiting for this reply. Open Work to check its status.')
      if (text.length > 4000) throw new AgentError('Shorten your feedback to 4,000 characters and resend.')
      if (selected.status === 'waiting') turn.question = selected.summary
      return {
        digest,
        turn,
        pending: ChatHandoff.parse({ action: 'revise', ...replyTo, feedback: text, document: input.document }),
      }
    }

    // Copy actual owner messages into the assignment. Neither the model's paraphrase nor its own
    // previous answers count as a source, even when the request is just "yes, draft that".
    const sources = recent.filter((_, i) => result.sources.includes(i + 1)).map((item) => item.text)
    const brief = [...sources, text].join('\n\n')
    if (brief.length > 12000)
      throw new AgentError('The combined brief exceeds 12,000 characters. Send a shorter, self-contained request.')
    const command = ChatHandoff.safeParse({
      action: 'assign',
      requestId,
      title: result.title,
      document:
        input.document ??
        (previousFile && result.sources.includes(recent.indexOf(previousFile.turn) + 1)
          ? previousFile.document
          : undefined),
      brief,
      due: result.due || undefined,
    })
    if (!command.success || result.sources.some((n) => n > recent.length))
      throw new AgentError(
        'The agent could not identify a clear brief or deadline. Restate your request and try again.',
      )
    return { digest, turn, pending: command.data }
  }

  async function send(agent: string, input: AgentMessage, observe?: ChatObserver) {
    return withLock(file + '.lock', async () => {
      const entries = await load()
      const digest = hash(JSON.stringify(input))
      let entry = entries.find(({ turn }) => turn.requestId === input.requestId)
      if (entry && entry.digest !== digest)
        throw new AgentError('That message was already used. Refresh the conversation and resend your new text.')
      let dispatch = false
      if (!entry) {
        entry = await prepare(agent, input, entries, digest, observe)
        if (input.document) {
          entry.document = input.document
          entry.turn.documentName = input.document.name
        }
        entries.push(entry)
        dispatch = !!entry.followUp
        // Save the exact command before changing an assignment. Retrying a lost reply must not
        // reclassify the message, grant fresh authority or launch a second job.
        await atomicWrite(file, JSON.stringify(entries), { sync: true })
        if (entry.broker) {
          const { chatRequest } = await import('#lib/agents/broker/chat.ts')
          entry.turn.reply = await chatRequest(input.text, undefined, undefined, input.requestId).catch(
            () => entry!.turn.reply,
          )
          delete entry.broker
          await atomicWrite(file, JSON.stringify(entries))
        }
        if (entry.image) {
          // Only the first acceptance launches a billable render. A lost reply can only read its status.
          await imageJob(input.requestId)
            .start({ root: store.contentRoot, ...entry.image })
            .catch(() => null)
        }
      }
      if (entry.pending) {
        const deliver = !!host.wakeAgent && !!(entry.appFeedback || entry.appReceipt || input.asFeedback)
        const receipt = await work.submit(agent, entry.pending, input.requestId, deliver)
        dispatch = deliver
        entry.turn.workId = receipt.selected!.id
        const status = receipt.selected?.feedbackStatus
        if (input.asFeedback && status?.direction) {
          const { scope, next, answered } = status.direction
          const target =
            scope === 'item'
              ? 'this result'
              : scope === 'assignment'
                ? 'the whole assignment'
                : scope === 'preference'
                  ? 'future work'
                  : 'this assignment'
          entry.turn.reply = [
            'Feedback saved for ' + target + '.',
            !answered && receipt.selected?.openQuestion ? 'The question remains open.' : '',
            'Next step — ' + next,
            receipt.selected?.scheduleNote ?? '',
          ]
            .filter(Boolean)
            .join(' ')
        }
        delete entry.pending
        // A retry can complete an older handoff after a newer turn has already advanced the event cursor.
        entries.splice(entries.indexOf(entry), 1)
        entries.push(entry)
        await atomicWrite(file, JSON.stringify(entries), { sync: true })
      }
      // Only committed feedback is visible to the agent. A busy worker or restart leaves it for Heartbeat.
      if (dispatch) void host.wakeAgent?.().catch(() => undefined)
      // Keep the receipt addressable for retries without consuming a visible chat turn per click.
      if (entry.appReceipt) return { protocol: 1 as const, agent, items: [], turns: [entry.turn] }
      return report(agent)
    }).catch((error) => {
      if (error instanceof OutboxError) throw new AgentError('The agent is still replying. Wait a moment and retry.')
      throw error
    })
  }
  async function image(requestId: string) {
    const asset = (await load()).find((entry) => entry.turn.requestId === requestId)?.image
    return asset ? readImage(store.contentRoot, asset.id).catch(() => null) : null
  }
  async function view(requestId: string) {
    return (await load()).find((entry) => entry.turn.requestId === requestId)?.turn.view ?? null
  }
  return { report, send, image, view }
}
