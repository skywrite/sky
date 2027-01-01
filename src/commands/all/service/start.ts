import { configureBinPath } from '#lib/sys/guessBinDirs.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { RELOAD_EXIT_CODE } from '#service/reload.ts'
import { enterService, failedService, upgrading } from '#service/upgrade.ts'
import { exit } from '#shared/sys/mod.ts'

export async function startService(local = false) {
  configureBinPath()

  // TODO: figure out why this isn't called
  globalThis.addEventListener('beforeunload', (_event) => {
    console.log('Notebook service is exiting...')
  })

  try {
    await enterService()
    if (local && upgrading()) exit(RELOAD_EXIT_CODE)
    const { default: run } = await import('#service/run.ts')
    await run()
  } catch (err) {
    console.error(err)
    if (local) exit(RELOAD_EXIT_CODE)
    await failedService()
    exit(1)
  }
}

if (import.meta.main) {
  const install = currentInstallation()
  const supervised = install.headless && process.env.SKY_SUPERVISED === '1'
  if (supervised && process.argv[2] === '--guest-service') {
    if (!process.send) throw new Error('The guest service requires its supervisor.')
    process.once('disconnect', () => exit(1))
  } else if (supervised && (await import('#lib/agents/managedGuest.ts')).managedGuest()) {
    const { DIR_SKY_LOCAL, PORT_SERVER } = await import('#config')
    const { supervise } = await import('#lib/agents/maintenance/watchdog.ts')
    exit(await supervise({ install, entry: import.meta.path, local: DIR_SKY_LOCAL, port: PORT_SERVER as number }))
  }
  const local = supervised
    ? await import('#lib/agents/maintenance/localSky.ts')
        .then(({ localService }) => localService(install))
        .catch(() => {
          console.warn('Could not load the selected local Sky copy. Starting the official service.')
        })
    : undefined
  if (local) {
    process.env.SKY_CODE_DIR = install.code
    try {
      const service: typeof import('./start.ts') = await import(local)
      await service.startService(true)
    } catch (error) {
      console.error('Local Sky startup failed. Reloading the official service.', error)
      exit(RELOAD_EXIT_CODE)
    }
  } else await startService()
}
