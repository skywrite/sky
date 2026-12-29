import { readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { chromium, type Page } from 'playwright'
import { browserBinary } from '#lib/browser/mcp/browserDriver.ts'
import { atomicWrite, hash } from '#lib/outbox/files.ts'
import { SaveAppToolInput } from '#lib/views/chatTool.ts'
import { compileView } from '#lib/views/compile.ts'
import type { ChoiceState } from '#lib/views/decisions.ts'
import { rasterPreview } from '#lib/views/workspacePhotos.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { getThemeAsset } from '../../../web/bundle.ts'
import { previewStamp } from './appBuilder.ts'

/** Exercise the real host controls and sandbox. No user session, live data access or real submission. */
export async function previewApp(file: string, exercise?: (page: Page) => Promise<void>) {
  const raw = await readFile(file, 'utf8')
  const draft = SaveAppToolInput.parse(JSON.parse(raw))
  const compiled = await compileView(draft.code)
  if (!compiled.ok) throw new Error(compiled.error)
  const photos: Record<string, { src: string; alt?: string }> = {}
  const folder = await realpath(dirname(file))
  for (const ref of draft.workspacePhotos ?? []) {
    const path = await realpath(join(folder, ref.path))
    if (!path.startsWith(folder + sep)) throw new Error('Preview photos must be inside the workspace.')
    const source = await readFile(path)
    ref.version = hash(source)
    const bytes = await rasterPreview(source)
    if (!bytes) throw new Error('Check photo ' + ref.id)
    photos[ref.id] = { src: 'data:image/jpeg;base64,' + bytes.toString('base64'), alt: ref.alt }
  }
  const executablePath = await browserBinary()
  if (!executablePath) throw new Error('Install Chromium in the VM to preview this app.')
  const bundle = await Bun.build({
    entrypoints: [join(import.meta.dir, '../../../web/client/apps/preview.tsx')],
    target: 'browser',
    format: 'iife',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const assets = new Map<string, string>()
  for (const output of bundle.outputs)
    assets.set(output.path.endsWith('.js') ? '/preview.js' : '/preview.css', await output.text())
  for (const name of ['viewRuntime.js', 'viewRuntime.css']) {
    const asset = await getThemeAsset(name)
    if (!asset) throw new Error('Missing Sky preview runtime.')
    assets.set('/_assets/' + name, new TextDecoder().decode(asset.content))
  }
  const browser = await chromium.launch({ executablePath, headless: true })
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    const origin = 'https://preview.invalid'
    const revision = hash(raw)
    const endpoint = '/apps/_api/agent/preview/' + draft.slug
    const state: ChoiceState = { choices: {}, pending: 0 }
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      const path = url.pathname
      if (path === '/' + draft.slug)
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>App Preview</title><link rel="stylesheet" href="/preview.css"></head><body style="max-width:980px;margin:auto;padding:16px;"><main id="root"></main><script src="/preview.js"></script></body></html>',
        })
      if (assets.has(path))
        return route.fulfill({
          contentType: path.endsWith('.js') ? 'application/javascript' : 'text/css',
          body: assets.get(path),
        })
      if (path === endpoint)
        return route.fulfill({
          json: {
            app: {
              slug: draft.slug,
              title: draft.title,
              summary: draft.summary,
              source: 'agent',
              origin: 'agent',
              ownerKey: 'preview',
              updatedAt: ZonedDateTime.now().toString(),
              revision,
            },
          },
        })
      if (path === endpoint + '/view')
        return route.fulfill({
          json: {
            compiled: compiled.compiled,
            photos,
            data: JSON.parse(draft.data ?? '{}'),
            feedback: { registration: 'preview', revision, workId: 'preview', state },
          },
        })
      if (path === endpoint + '/choices') {
        const { choice } = route.request().postDataJSON()
        if (choice?.value) {
          state.choices[choice.id] = choice.value
          state.last = { id: choice.id, title: choice.title }
        } else if (choice) {
          delete state.choices[choice.id]
          delete state.last
        }
        return route.fulfill({ json: state })
      }
      if (path === endpoint + '/answer')
        return route.fulfill({ json: { requestId: route.request().postDataJSON().requestId, workId: 'preview' } })
      return route.fulfill({ json: {} })
    })
    page.setDefaultTimeout(8000)
    for (const [name, width, height] of [
      ['desktop', 1280, 840],
      ['phone', 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.goto(origin + '/' + draft.slug)
      const frame = page.frameLocator('iframe.sky-view-iframe')
      await frame
        .locator('#sky-view-root')
        .waitFor()
        .catch(async () => {
          const message = errors.join(' ') || (await page.locator('body').innerText())
          throw new Error('The preview did not open. ' + message.slice(0, 600))
        })
      await page.evaluate(async () => {
        await document.fonts.ready
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      const path = file + '.' + name + '.png'
      await page.screenshot({ path, fullPage: true, animations: 'disabled' })
      if (
        (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) ||
        (await frame.locator('html').evaluate((node) => node.scrollWidth > node.clientWidth + 1))
      )
        errors.push(name + ' horizontal overflow')
      if (await page.locator('.sky-view-fallback, .sky-apps-error').count()) errors.push(name + ' render error')
      console.info(name + ' preview saved to ' + path)
    }
    const option = page.locator('.sky-app-choices [role=group] button').first()
    if (await option.count()) {
      await option.click()
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
      await page.getByRole('button', { name: 'Undo', exact: true }).waitFor({ state: 'hidden' })
      console.info('Simulated a choice and undo.')
    }
    if (exercise) await exercise(page)
    if (errors.length) throw new Error(errors.join('\n'))
    await atomicWrite(file + '.preview', previewStamp(raw, draft.workspacePhotos))
    console.info('Previewed ' + revision + '. Linked folders and live datasets were not queried.')
  } finally {
    await browser.close()
  }
}
if (import.meta.main) await previewApp(resolve(process.argv[2]!))
