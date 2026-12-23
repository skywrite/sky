import { currentInstallation } from '#lib/upgrade/current.ts'
import { RELOAD_EXIT_CODE } from '#service/reload.ts'
import { enterService, failedService, upgrading } from '#service/upgrade.ts'
import { exit } from '#shared/sys/mod.ts'

export async function startService(local = false) {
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
