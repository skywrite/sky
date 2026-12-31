import process from 'node:process'
import { createInterface } from 'node:readline'
import { AgentError, createAgentsHost, setupBusy } from '../host.ts'
import { connect } from './channel.ts'
import type { Binding } from './connection.ts'
import { installRequest, packageSource, pendingReviews, type Receipt } from './policy.ts'
import { beginInstallation, entry, jobs, reconcile, record } from './state.ts'

const failed = (message: string): Receipt => ({ success: false, status: 'failed', message, packages: [] })
const changed = 'This agent has changed. Refresh the profile before managing software.'
const busy = 'Wait for setup or the current package operation to finish, then try again.'

// Owner-only control pipe. The guest has no way to select or replace this binding.
const input = createInterface({ input: process.stdin })
input.once('line', async (line) => {
  const { binary, owner, key, registration, roots } = JSON.parse(line) as Binding
  const host = createAgentsHost({ DIR_SKY_LOCAL: owner, agentRoots: () => roots })

  // The requesting machine is bound to the owner's channel, never to any field in the request.
  async function install(body: unknown): Promise<Receipt> {
    process.stdout.write('B')
    try {
      const worker = jobs(roots)
      const request = installRequest.safeParse(body)
      const start = () =>
        host.withAgent(key, async (current) => {
          if (current.registration !== registration) throw new AgentError(changed)
          const { state, running } = await reconcile(roots, registration)
          if (!request.success || state.settings.install === 'off') {
            const message = request.success
              ? 'Software installation is disabled in Settings → Software & Updates.'
              : 'Use 1 to 32 exact package names. Commands, options, repositories, URLs and local files are not accepted.'
            await record(roots, state, {
              ...entry(
                'install',
                request.success ? request.data.packages : [],
                request.success ? packageSource(request.data) : undefined,
              ),
              status: 'denied',
              message,
            })
            return { rejected: { ...failed(message), status: 'denied' as const } }
          }
          if (running) return { wait: (await worker.status())!.id }
          if (await setupBusy(roots)) throw new AgentError(busy)
          const packages = [...new Set(request.data.packages)]
          const source = packageSource(request.data)
          const pending = pendingReviews(state.history)
          if (
            pending.some(
              (item) =>
                item.kind === 'install' &&
                (item.source ?? 'ubuntu') === source &&
                JSON.stringify(item.packages) === JSON.stringify(packages),
            )
          )
            return {
              rejected: {
                ...failed('These packages already await review in Settings → Software & Updates.'),
                status: 'review' as const,
              },
            }
          if (pending.length >= 20)
            throw new AgentError(
              'Resolve pending package requests in Settings → Software & Updates before requesting more.',
            )
          const task = entry('install', packages, source)
          await beginInstallation(roots, task, state.settings.install, 'agent')
          const job = await worker.start({
            roots,
            port: current.port,
            registration,
            entry: task,
            access: state.settings.install,
          })
          return { id: job.id }
        })
      let active = await start()
      if (active.wait) {
        await worker.wait(active.wait).catch(() => {})
        active = await start()
      }
      if (active.rejected) return active.rejected
      if (!active.id) return failed(busy)
      const { entry: done, inventory, tools } = await worker.wait(active.id)
      await host.withAgent(key, async (current) => {
        if (current.registration === registration) await reconcile(roots, registration)
      })
      return {
        success: done.status === 'complete',
        status: done.status,
        // Raw worker diagnostics may include host paths. Keep them in the owner's history.
        message:
          done.status === 'failed'
            ? 'Could not install ' +
              done.packages.join(', ') +
              '. Check the package names and see Software & Updates for details.'
            : done.status === 'review'
              ? done.message + ' See Settings → Software & Updates.'
              : done.message,
        packages: (tools ?? inventory?.installed)?.filter((p) => done.packages.includes(p.name)) ?? [],
      }
    } catch (error) {
      return failed(
        error instanceof AgentError
          ? error.message
          : 'The package worker stopped. Check Settings → Software & Updates before retrying.',
      )
    } finally {
      process.stdout.write('E')
    }
  }

  const channel = await connect(
    binary,
    roots,
    install,
    () => {
      input.close()
      process.stdin.destroy()
    },
    () => process.stdout.write('R'),
  )
  if (process.stdin.readableEnded) channel.stop()
  else input.once('close', channel.stop)
})
