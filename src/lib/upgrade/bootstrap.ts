/**
 * Standalone firmware-style code updater. Bundled to ~/.sky/upgrades/<hash>/bootstrap.mjs
 * outside the checkout so code delivery never depends on AI, Pi, notebook readers, or the
 * Sky service booting cleanly.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { parse } from 'jsonc-parser'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { skyLocalDir } from '#shared/config/roots.ts'
import { build, prepare, smoke, withCandidate } from './build.ts'
import { CIError, DEFAULT_CI_GATE, formatCIError, selectGate, verifyCI, type CIGate, type CIResult } from './ci.ts'
import { connected, connectivity, disconnected, intervalMs } from './connectivity.ts'
import { discover, pinned, recheck, type Range } from './discovery.ts'
import { assertIdle, Busy, closeGate, drain, participants, paused } from './gate.ts'
import { gitText, remoteHead, RemoteHeadError, revision } from './git.ts'
import { guestBinary } from './guestBun.ts'
import { prepareRescue, rescueFile, watchUpgrade } from './safety.ts'
import { snapshot } from './snapshot.ts'
import { installation, nowMs, policy, type Installation, type UpdatePolicy } from './state.ts'
import { exclusive, remoteCheckFailed, updateProblem, type Report } from './status.ts'
import { applySnapshot, reconcile } from './transaction.ts'
import { temporary } from './workspace.ts'

export interface FirmwareTools {
  ci: (
    code: string,
    target: string,
    options?: { gate?: CIGate; signal?: AbortSignal; cacheDir?: string },
  ) => Promise<CIResult>
  builds: {
    prepare: typeof prepare
    smoke: typeof smoke
  }
  remote: typeof remoteHead
  check: typeof discover
  nowMs: () => number
}

export const firmwareTools: FirmwareTools = {
  ci: verifyCI,
  builds: { prepare, smoke },
  remote: remoteHead,
  check: discover,
  nowMs,
}

export class FirmwareWaitingForCI extends Error {
  readonly result: CIResult
  readonly gate: CIGate
  readonly runUrl?: string

  constructor(result: CIResult) {
    super(formatCIError(result))
    this.result = result
    this.gate = result.gate
    this.runUrl = result.runUrl
  }
}

export class FirmwareDeferred extends Error {
  readonly gate?: CIGate
  readonly runUrl?: string

  constructor(message: string, meta?: { gate?: CIGate; runUrl?: string }) {
    super(message)
    this.gate = meta?.gate
    this.runUrl = meta?.runUrl
  }
}

export const firmwareCiCacheDir = (install: Installation) => path.join(install.root, 'ci-cache')

export async function verifyCodeCI(
  install: Installation,
  target: string,
  tools: Pick<FirmwareTools, 'ci'>,
  gate: CIGate = DEFAULT_CI_GATE,
  signal?: AbortSignal,
): Promise<CIResult> {
  const result = await tools.ci(install.code, target, { gate, signal, cacheDir: firmwareCiCacheDir(install) })
  if (result.gate !== gate || result.target !== target) {
    throw new CIError(
      `Cannot verify CI gate ${gate} for ${target.slice(0, 8)}: CI result did not match the requested gate or commit.`,
      { gate, target, runUrl: result.runUrl },
    )
  }
  if (result.status === 'pending') throw new FirmwareWaitingForCI(result)
  if (result.status !== 'passed') {
    throw new CIError(formatCIError(result), {
      gate: result.gate,
      target: result.target,
      runUrl: result.runUrl,
      result,
    })
  }
  return result
}

/**
 * Rehearse and atomically switch only the Sky checkout (plus frozen deps and Bun runtime).
 * Never runs AI, never scans or touches the notebook, and automatically rolls back if
 * the new build fails smoke verification or fails to start.
 */
export async function flashCode(
  install: Installation,
  range: Range,
  options: {
    automatic: boolean
    gate: CIGate
    migratePending: boolean
    signal?: AbortSignal
    authorize: () => Promise<void>
  },
  tell: Report,
  tools: Pick<FirmwareTools, 'ci' | 'builds'> = firmwareTools,
) {
  const { target } = range
  const { root } = install
  const { automatic, gate, migratePending, signal } = options
  const authorize = async () => {
    signal?.throwIfAborted()
    await options.authorize()
    if (automatic) {
      const settings = await policy(install)
      if (settings.mode === 'off') throw new FirmwareDeferred('Automatic update settings changed.', { gate })
      if (
        gate === 'autonomous-ready' &&
        selectGate({ automatic: true, mode: settings.mode, headless: install.headless }) !== 'autonomous-ready'
      )
        throw new FirmwareDeferred('Automatic update settings changed.', { gate })
    } else if (gate !== 'personal-ready') {
      throw new Error('Manual upgrades require the personal-ready CI gate.')
    }
  }
  await authorize()
  await tell('checking', `Checking CI gate ${gate} in GitHub Actions.`, target, undefined, { gate, runUrl: undefined })
  const initialCI = await verifyCodeCI(install, target, tools, gate, signal)
  await tell('rehearsing', 'Testing Sky in an isolated checkout.', target, undefined, {
    gate,
    runUrl: initialCI.runUrl,
  })
  await recheck(install, range)
  await temporary(install, async (scratch) =>
    withCandidate(
      install,
      target,
      scratch,
      async (code) => {
        const book = path.join(scratch, 'book')
        const candidate = build(install, code, path.join(scratch, 'new'), book)
        await tools.builds.prepare(candidate, signal)
        await tools.builds.smoke(candidate, signal)
        if (await gitText(code, 'status', '--porcelain'))
          throw new Error('The candidate changed its source or lockfiles.')
        signal?.throwIfAborted()
        await authorize()
        if (automatic) assertIdle(await participants(root))
        await prepareRescue(root)
        const finalCI = await verifyCodeCI(install, target, tools, gate, signal)
        await authorize()
        await tell('draining', 'Waiting for active work to finish.', target, undefined, {
          gate,
          runUrl: finalCI.runUrl,
        })
        const pause = await closeGate(root, automatic)
        try {
          await watchUpgrade(root, pause)
          await drain(root, automatic ? 15_000 : 120_000, signal)
          await authorize()
          await recheck(install, range)
          const record = await snapshot(
            install,
            { candidate, range, scratch },
            async () => {
              await recheck(install, range)
              await authorize()
            },
            signal,
          )
          await authorize()
          await tell('applying', 'Applying the rehearsed changes.', target, undefined, {
            gate,
            runUrl: finalCI.runUrl,
          })
          await applySnapshot(install, record, pause, async () => {
            await tell('verifying', 'Verifying the CLI, web app and service.', target, undefined, {
              gate,
              runUrl: finalCI.runUrl,
            })
            const live = build(install, install.code, path.join(scratch, 'live'), install.notebook)
            if (candidate.runtime) live.bun = guestBinary(install.home)
            await tools.builds.smoke(live)
            const home = skyLocalDir(install.home)
            if (!existsSync(path.join(home, 'config.jsonc')) && !existsSync(path.join(home, 'extensions'))) {
              const manifest = await readJson<unknown>(path.join(skyLocalDir(live.home), 'sky.commands.json'))
              if (manifest) await writeJson(path.join(home, 'sky.commands.json'), manifest, 2)
            }
          })
        } catch (error) {
          let outcome
          try {
            outcome = await reconcile(root, true)
          } catch (recovery) {
            throw new Error(
              `Upgrade stopped. ${String(recovery)} Writes remain paused. Inspect sky upgrade:status and run bun "${rescueFile(root)}" to retry recovery.`,
            )
          }
          if (outcome === 'restored') {
            const reason = error instanceof Error ? error.message : 'Live verification failed.'
            const restored = 'the previous build' + (candidate.runtime ? ' and Bun runtime' : '')
            throw new Error(`${reason} Sky restored ${restored}.`, { cause: error })
          }
          if (outcome !== 'committed') throw error
        }
        await tell(
          'updated',
          (migratePending
            ? `Updated Sky to ${target.slice(0, 8)}. Ready to check notebook migrations.`
            : `Updated Sky to ${target.slice(0, 8)}. Notebook migrations are off.`) +
            (candidate.runtime ? ` Updated Bun to ${candidate.runtime.version}.` : ''),
          target,
          undefined,
          { gate, runUrl: finalCI.runUrl, from: range.buildHead, ...(migratePending && { migratePending: true }) },
        )
      },
      signal,
    ),
  )
}

function expandHome(value: string, home: string): string {
  return value === '~' ? home : value.startsWith('~/') ? path.join(home, value.slice(2)) : value
}

/** Resolve the installation without importing #config, so a malformed config never bricks firmware updates. */
export function resolveBootInstallation(): Installation | null {
  const home = process.env.HOME || homedir()
  const configPath = path.join(skyLocalDir(home), 'config.jsonc')
  let parsed: Record<string, unknown> = {}
  try {
    if (existsSync(configPath)) {
      const value = parse(readFileSync(configPath, 'utf8'))
      if (value && typeof value === 'object') parsed = value as Record<string, unknown>
    }
  } catch {
    // Keep going with env/default paths when config.jsonc is unreadable.
  }
  const code =
    process.env.SKY_CODE_DIR ||
    (typeof parsed.codeDir === 'string' && parsed.codeDir ? expandHome(parsed.codeDir, home) : '') ||
    path.resolve(process.cwd(), '..')
  const notebook =
    process.env.SKY_DIR ||
    (typeof parsed.dir === 'string' && parsed.dir ? expandHome(parsed.dir, home) : '') ||
    path.join(home, 'Sky')
  if (!existsSync(path.join(code, '.git')) || !existsSync(notebook)) return null
  const headless =
    parsed.headless === true ||
    (process.platform === 'linux' && home === '/home/sky' && existsSync('/usr/local/bin/sky-boot'))
  return installation(code, notebook, home, headless)
}

interface Poll {
  minute?: number
  night?: string
  retry?: number
}

/**
 * Pre-boot autonomous firmware check called by bin/sky-service before start.ts.
 * Rate-limited to once per minute via poll.json so crash loops never spam GitHub.
 * Never runs AI or notebook migrations; flashes CI-green code so broken builds self-heal.
 */
export async function bootFirmwareCheck(install: Installation, tools: FirmwareTools = firmwareTools): Promise<boolean> {
  const settings: UpdatePolicy = await policy(install)
  if (settings.mode !== 'autonomous' || paused(install.root)) return false
  const pollPath = path.join(install.state, 'poll.json')
  const slot = await withProcessLock(path.join(install.root, 'poll-lock'), async () => {
    const [previous, connection] = await Promise.all([readJson<Poll>(pollPath), connectivity(install)])
    const now = tools.nowMs()
    const retry = connection?.retryAt
    if (retry && retry > now && now >= (connection.lastFailure?.at ?? 0)) return null
    const due = retry !== undefined && previous?.retry !== retry
    const minute = Math.floor(now / intervalMs)
    if (!due && previous?.minute === minute) return null
    const next: Poll = { ...previous, minute, ...(due && { retry }) }
    await writeJson(pollPath, next)
    return next
  })
  if (!slot) return false
  const gate = selectGate({ automatic: true, mode: settings.mode, headless: install.headless })
  let flashed = false
  await exclusive(install, async (tell) => {
    const started = tools.nowMs()
    try {
      const remote = await tools.remote(install.code)
      const head = (await revision(install.code, 'HEAD'))?.sha ?? null
      const held = await readJson<{ target: string }>(path.join(install.state, 'restored.json'))
      if (head === remote || (remote && held?.target === remote)) {
        await connected(install, tools.nowMs())
        if (remote && remoteCheckFailed(await updateProblem(install))) {
          await tell('checked', 'Sky can reach origin/main again.', remote)
        }
        return
      }
      const checked = await tools.check(install)
      if (checked.remoteFailure) throw new RemoteHeadError(checked.remoteFailure, 'fetch')
      if (checked.target) await connected(install, tools.nowMs())
      if (checked.blocked.length) {
        await tell('blocked', checked.blocked.join(' '), checked.target ?? undefined)
        return
      }
      const range = pinned(checked)
      if (held?.target === range.target || range.buildHead === range.target) return
      await flashCode(
        install,
        range,
        {
          automatic: true,
          gate,
          migratePending: settings.migrate,
          authorize: async () => {
            const current = await policy(install)
            if (current.mode !== 'autonomous')
              throw new FirmwareDeferred('Automatic update settings changed.', { gate })
          },
        },
        tell,
        tools,
      )
      flashed = true
    } catch (error) {
      if (error instanceof RemoteHeadError) {
        await disconnected(install, error, started, tools.nowMs())
        return
      }
      if (error instanceof FirmwareDeferred || error instanceof Busy) {
        await tell('deferred', error.message, undefined, undefined, {
          gate: error instanceof FirmwareDeferred ? (error.gate ?? gate) : gate,
          runUrl: error instanceof FirmwareDeferred ? error.runUrl : undefined,
          waitingForApp: error instanceof Busy && !!error.appTitle,
        })
        return
      }
      if (error instanceof FirmwareWaitingForCI) {
        await tell('deferred', error.message, error.result.target, undefined, {
          gate: error.gate,
          runUrl: error.runUrl,
        })
        return
      }
      throw error
    }
  })
  return flashed
}

if (import.meta.main && process.argv[2] === '--boot') {
  const install = resolveBootInstallation()
  if (install) {
    await bootFirmwareCheck(install).catch((error) => {
      console.error('Sky bootstrap check:', error instanceof Error ? error.message : String(error))
    })
  }
}
