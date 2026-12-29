import { randomUUID } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { DIR_SKY_LOCAL } from '#config'
import { withCodexServer, MissingCodexThread } from '#lib/coding/codexServer.ts'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { isolatedWorkerEnv } from '#lib/jobs/mod.ts'
import { getProfile, taskProfile, type ModelProfile } from '#shared/ai/models.ts'
import { sharedFetch } from '#shared/ai/sharedInference.ts'
import { codexPreset } from '#universal/ai/codex.ts'
import { presetEffort } from '#universal/ai/effort.ts'
import { withAgentAutonomy } from '../autonomyPrompt.ts'
import { ModelRejection, readFailure } from '../inference/rejection.ts'
import { instructions, interrupted } from './brief.ts'
import { codexBinary } from './codexInstall.ts'
import { closeJob, openJob } from './jobs.ts'
import { terminalGuest, type TerminalHarness, type TerminalMission, type TerminalProgress } from './mod.ts'
import { incomplete, observedOutcome, reportRules, terminalResult, type TerminalResult } from './outcome.ts'
import { guestTools, type GuestTool } from './tools.ts'

const outputSchema = z.toJSONSchema(terminalResult.extend({ rollback: z.string().nullable() }), { target: 'draft-7' })
const started = z.object({ thread: z.object({ id: z.uuid() }) })
const itemSchema = z.object({
  type: z.string(),
  status: z.string().optional(),
  text: z.string().optional(),
  phase: z.string().nullish(),
  exitCode: z.number().nullish(),
  success: z.boolean().nullish(),
  tool: z.string().optional(),
})
const disconnected =
  'Codex is disconnected. Enable Codex in the agent’s AI & Shared Models settings on the Mac and start its Sky service.'

export function codexModel(profile: ModelProfile = getProfile(taskProfile('agent-codex'))) {
  if (!codexPreset(profile))
    throw new Error('Choose a standard OpenAI preset in Settings → AI → Models → By Task → Agent coding with Codex.')
  return { model: profile.model, effort: presetEffort(profile) }
}

export const runCodex: TerminalHarness = async (mission, signal, progress, job) => {
  if (!terminalGuest()) throw new Error('Codex requires a managed Sky agent VM.')
  signal.throwIfAborted()
  const model = codexModel()
  const binary = await codexBinary(signal, progress)
  const key = job ?? 'codex-' + randomUUID()
  const folder = await openJob(key)
  try {
    return await codexSession({
      binary,
      model,
      cwd: homedir(),
      mission,
      signal,
      progress,
      folder,
      ephemeral: !job,
      tools: await guestTools(signal),
      network: sharedFetch(join(DIR_SKY_LOCAL, 'codex.sock')),
    })
  } finally {
    if (!job) await closeJob(key)
  }
}

/** Translate the native CLI's localhost HTTP stream to the private host-initiated relay.
 * No API key, ChatGPT credential, proxy environment variable or provider fallback in the VM. */
function bridge(network: typeof fetch, signal: AbortSignal, model: string) {
  const path = '/' + randomUUID() + '/backend-api'
  const refused = new AbortController()
  let problem: Error | undefined
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    maxRequestBodySize: 24 * 1024 * 1024,
    async fetch(request, listener) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== path + '/codex/responses')
        return new Response(null, { status: 404 })
      listener.timeout(request, 0)
      try {
        const body = await request.text()
        if (JSON.parse(body).model !== model) return new Response(null, { status: 403 })
        const response = await network('sky:codex', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: AbortSignal.any([signal, request.signal]),
        })
        const failure = readFailure(response.headers)
        problem = response.ok
          ? undefined
          : response.status === 401
            ? new Error(
                'Install or update Codex on the Mac, run codex login and sign in with ChatGPT. Then retry this mission.',
              )
            : failure?.rule === 'daily_requests'
              ? new ModelRejection(failure)
              : response.status === 429
                ? new Error('Codex usage limit reached. Check your plan and retry when capacity returns.')
                : new Error(
                    'Codex refused the request (HTTP ' +
                      response.status +
                      '). Check your plan and the Agent coding with Codex preset.',
                  )
        // The Mac has already tried one refresh. Native stream retries would otherwise repeat
        // a login failure, a rejected model or an exhausted budget several times in one turn.
        if (problem && response.status >= 400 && response.status < 500 && failure?.rule !== 'busy')
          refused.abort(problem)
        return response
      } catch {
        problem = new Error(disconnected)
        return new Response(null, { status: 503 })
      }
    },
  })
  const url = 'http://127.0.0.1:' + server.port + path
  const flags = [
    '-c',
    'chatgpt_base_url="' + url + '"',
    '-c',
    'model_provider="sky"',
    '-c',
    'model_providers.sky={name="Sky",base_url="' + url + '/codex",wire_api="responses",supports_websockets=false}',
    '-c',
    'web_search="disabled"',
    '--disable',
    'apps',
    '--disable',
    'plugins',
    '--disable',
    'remote_plugin',
    '-c',
    'check_for_update_on_startup=false',
  ]
  return {
    flags,
    signal: AbortSignal.any([signal, refused.signal]),
    problem: () => problem,
    stop: () => server.stop(true),
  }
}

async function toolReply(tools: GuestTool[], params: Record<string, unknown>, signal: AbortSignal) {
  const tool = tools.find((tool) => tool.name === params.tool)
  try {
    if (!tool || typeof params.callId !== 'string') throw new Error('Unknown guest tool.')
    const result = await tool.execute(params.callId, params.arguments, signal)
    return {
      success: true,
      contentItems: result.content.flatMap((item) =>
        item.type === 'text' ? [{ type: 'inputText', text: item.text }] : [],
      ),
    }
  } catch (error) {
    signal.throwIfAborted()
    const text = error instanceof Error ? error.message : 'The guest tool failed.'
    return { success: false, contentItems: [{ type: 'inputText', text }] }
  }
}

function outcome(text: string, observed: boolean, lastFailed: boolean) {
  try {
    const value = JSON.parse(text)
    if (value.rollback === null) delete value.rollback
    const result = terminalResult.safeParse(value)
    if (result.success) return observedOutcome(result.data, observed, lastFailed)
  } catch {
    /* A truncated turn is evidence only. */
  }
  return incomplete(text || 'Codex ended without a structured report.')
}

/** CODEX_HOME lives on the private guest disk. Each unfinished mission owns exactly one thread. */
export async function codexSession({
  binary,
  model,
  cwd,
  mission,
  signal,
  progress,
  folder,
  ephemeral = false,
  tools,
  network,
}: {
  binary: string
  model: ReturnType<typeof codexModel>
  cwd: string
  mission: TerminalMission
  signal: AbortSignal
  progress?: TerminalProgress
  folder: string
  ephemeral?: boolean
  tools: GuestTool[]
  network: typeof fetch
}): Promise<TerminalResult> {
  signal.throwIfAborted()
  const previous = (await readdir(folder)).length > 0
  const home = join(folder, 'codex')
  await mkdir(home, { recursive: true, mode: 0o700 })
  const saved = join(home, 'thread.json')
  const relay = bridge(network, signal, model.model)
  try {
    const env = isolatedWorkerEnv()
    return await withCodexServer(
      binary,
      cwd,
      { ...env, PATH: join(dirname(binary), '../codex-path') + ':' + env.PATH, HOME: cwd, CODEX_HOME: home },
      relay.flags,
      relay.signal,
      async ({ call, next, send }) => {
        const existing = z.uuid().safeParse(await readJson(saved))
        const settings = {
          cwd,
          model: model.model,
          approvalPolicy: 'never',
          developerInstructions: await withAgentAutonomy(
            [
              instructions,
              reportRules,
              'Return the structured final result. Use null for rollback if there is nothing to undo.',
            ].join(' '),
          ),
        }
        let thread: unknown
        if (existing.success) {
          try {
            thread = await call('thread/resume', { ...settings, threadId: existing.data, excludeTurns: true })
          } catch (error) {
            // A crash between writing the ID and Codex persisting its first turn can leave only the ID.
            if (!(error instanceof MissingCodexThread)) throw error
          }
        }
        if (!thread)
          thread = await call('thread/start', {
            ...settings,
            ephemeral,
            allowProviderModelFallback: false,
            dynamicTools: tools.map(({ name, description, parameters }) => ({
              type: 'function',
              name,
              description,
              inputSchema: parameters,
            })),
          })
        const threadId = started.parse(thread).thread.id
        if (!ephemeral) await writeJson(saved, threadId, undefined, { sync: true })
        const text = (previous ? interrupted + '\n\n' : '') + JSON.stringify(mission)
        // The security boundary is the managed guest, just as for Pi. Never issue a turn on the Mac.
        await call('turn/start', {
          threadId,
          ...model,
          input: [{ type: 'text', text, text_elements: [] }],
          outputSchema,
          sandboxPolicy: { type: 'externalSandbox', networkAccess: 'enabled' },
        })
        let answer = ''
        let observed = false
        let lastFailed = false
        let count = 0
        const failures = new Map<string, number>()
        for (;;) {
          const { method, params, id } = await next()
          if (id !== undefined) {
            if (method === 'item/tool/call' && params?.threadId === threadId) {
              send({ id, result: await toolReply(tools, params, signal) })
            } else send({ id, error: { code: -32601, message: 'Unavailable in this VM.' } })
            continue
          }
          if (params?.threadId !== threadId) continue
          if (method === 'turn/completed') {
            if (!z.object({ status: z.literal('completed') }).safeParse(params.turn).success)
              throw (
                relay.problem() ??
                new Error('Codex did not complete the turn. Inspect partial changes before retrying.')
              )
            return outcome(answer, observed, lastFailed)
          }
          if (method !== 'item/started' && method !== 'item/completed') continue
          const item = itemSchema.parse(params.item)
          if (item.type === 'agentMessage' && method === 'item/completed' && item.phase !== 'commentary')
            answer = item.text ?? ''
          const tool =
            item.type === 'commandExecution'
              ? 'exec_command'
              : item.type === 'fileChange'
                ? 'apply_patch'
                : item.type === 'dynamicToolCall'
                  ? item.tool
                  : undefined
          if (!tool) continue
          answer = ''
          if (method === 'item/started') {
            progress?.('Codex · ' + ++count + ' · ' + tool)
            continue
          }
          lastFailed =
            item.status !== 'completed' ||
            (item.type === 'commandExecution' && item.exitCode !== 0) ||
            (item.type === 'dynamicToolCall' && item.success !== true)
          observed ||= !lastFailed
          const before = failures.get(tool) ?? 0
          const after = lastFailed ? before + 1 : 0
          failures.set(tool, after)
          if (!after || after >= 3)
            progress?.('Codex · ' + tool + (after ? ' failed' : before >= 3 ? ' recovered' : ' succeeded'), {
              tool,
              failures: after,
            })
        }
      },
    )
  } finally {
    await relay.stop()
  }
}
