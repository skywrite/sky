import { createRequire } from 'node:module'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import type { Browser, BrowserContext, CDPSession, Page } from 'playwright'
import { runExecutable } from '#lib/sys/mod.ts'
import { resolveDownloadLocations } from '../downloadLocations.ts'
import { NATIVE_BROWSER } from '../signIn/nativeBrowser.ts'
import { resolveExtensionProfile } from './profile.ts'
import { ExistingBrowserError, type ExistingBrowserSettings } from './settings.ts'
import { backgroundTaskPage, classifyExtensionInitialTab, closeTaskTabs, taskWindowLauncher } from './taskWindow.ts'

export type PageProtocol = Pick<CDPSession, 'send' | 'on' | 'off'>
export interface ExistingBrowserConnection {
  context: BrowserContext
  page: Page
  profileDirName?: string
  downloadDirectories?: readonly string[]
  protocol(page: Page): Promise<PageProtocol>
  /** Select only the owned task tab, preserving the foreground window. */
  activateTaskTab?(): Promise<void>
  /** Bring the owned task window to the person, restoring it if they minimized it. */
  showTaskWindow?(): Promise<void>
  close(): Promise<void>
}

// Sky pins Playwright. Its exported MCP factory supplies the official extension
// relay, which public chromium.connectOverCDP alone cannot establish.
const require = createRequire(import.meta.url)
const { tools } = require('playwright-core/lib/coreBundle') as {
  tools: {
    resolveCLIConfigForMCP(options: Record<string, unknown>, env: Record<string, string>): Promise<unknown>
    createBrowserWithInfo(
      config: unknown,
      client: { clientName: string },
      options: Record<string, unknown>,
      published: { title: string },
    ): Promise<{ browser: Browser }>
  }
}

/** Only called inside a task worker: the token never reaches model tools or driver files. */
export async function connectExistingBrowser(
  token: string,
  settings: ExistingBrowserSettings,
  options: {
    signal?: AbortSignal
    executablePath?: string
    userDataDir?: string
    homeDir?: string
    background?: boolean
  } = {},
): Promise<ExistingBrowserConnection> {
  let browser: Browser | undefined
  let page: Page | undefined
  let control: Page | undefined
  let closePages: (() => Promise<void>) | undefined
  let launcher: Awaited<ReturnType<typeof taskWindowLauncher>> | undefined
  const previousToken = process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN
  try {
    options.signal?.throwIfAborted()
    const profileDirName = await resolveExtensionProfile({ ...options, profileDirName: settings.profileDirName })
    options.signal?.throwIfAborted()
    process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN = token
    const executablePath = options.executablePath ?? NATIVE_BROWSER.executablePath
    if (options.background) launcher = await taskWindowLauncher(executablePath)
    const args = {
      extension: true,
      tabGroup: false,
      background: Boolean(options.background),
      executablePath: launcher?.executablePath ?? executablePath,
      profileDirName,
      ...(options.userDataDir ? { userDataDir: options.userDataDir } : {}),
    }
    const config = await tools.resolveCLIConfigForMCP(args, {})
    browser = (await tools.createBrowserWithInfo(config, { clientName: 'Sky' }, args, { title: 'Sky' })).browser
    // The factory publishes every browser it creates so Playwright's own CLI can attach.
    // Only this worker drives an everyday browser, so withdraw that before any page opens.
    await browser.unbind()
    const context = browser.contexts()[0]
    if (!context) throw new Error('No extension context')
    // Never reuse, navigate, or close a pre-existing tab. Token auth in
    // Extension 0.6+ converts its own connect page to a single owned
    // about:blank tab; older unpacked extensions keep connect.html.
    const initial = classifyExtensionInitialTab(context)
    let activateTaskTab: (() => Promise<void>) | undefined
    let showTaskWindow: (() => Promise<void>) | undefined
    // Record each owned tab before checking cancellation so the error path can close it.
    if (initial.kind === 'connect') {
      control = initial.control
      options.signal?.throwIfAborted()
      if (options.background) {
        const task = await backgroundTaskPage(context, control)
        page = task.page
        closePages = task.close
        activateTaskTab = task.activateTaskTab
        showTaskWindow = task.showTaskWindow
      } else {
        page = await context.newPage()
      }
    } else {
      page = initial.page
      options.signal?.throwIfAborted()
      let currentTab = page
      context.on('page', (next) => {
        currentTab = next
        void keepRendering(next)
      })
      closePages = async () => {
        const tabs = context.pages().filter((candidate) => !candidate.isClosed())
        if (!tabs.includes(currentTab) && !currentTab.isClosed()) tabs.push(currentTab)
        await Promise.all(tabs.map((tab) => tab.close().catch(() => {})))
      }
      activateTaskTab = async () => {
        const active = context.pages().find((candidate) => !candidate.isClosed()) ?? currentTab
        currentTab = active
        if (!options.background) await active.bringToFront().catch(() => {})
      }
      showTaskWindow = async () => {
        const active = context.pages().find((candidate) => !candidate.isClosed()) ?? currentTab
        currentTab = active
        await restoreWindowIfMinimized(active)
        await active.bringToFront().catch(() => {})
        if (process.platform === 'darwin') {
          await runExecutable('/usr/bin/open', ['-a', executablePath], { timeout: 5000 }).catch(() => {})
        }
      }
    }
    await keepRendering(page)
    const ownedPage = page
    const ownedControl = control
    const connected = browser
    const downloads = await resolveDownloadLocations({ ...options, profileDirName })
    return {
      context,
      page,
      profileDirName,
      downloadDirectories: downloads.locations.map((location) => location.path),
      protocol: existingPageProtocol,
      ...(activateTaskTab ? { activateTaskTab } : {}),
      ...(showTaskWindow ? { showTaskWindow } : {}),
      close: async () => {
        // A background renderer can stop answering input and page-close calls.
        // Disconnect the relay even when that tab never acknowledges close.
        if (closePages) await Promise.race([closePages(), delay(2000, undefined, { ref: false })])
        else {
          await Promise.race([ownedPage.close().catch(() => {}), delay(2000, undefined, { ref: false })])
          if (ownedControl)
            await Promise.race([ownedControl.close().catch(() => {}), delay(2000, undefined, { ref: false })])
        }
        // A CDP-connected Browser.close disconnects the relay; it does not quit Brave.
        await connected.close().catch(() => {})
      },
    }
  } catch (error) {
    if (closePages || control)
      await Promise.race([closePages?.() ?? closeTaskTabs(control!), delay(2000, undefined, { ref: false })])
    else await page?.close().catch(() => {})
    await browser?.close().catch(() => {})
    options.signal?.throwIfAborted()
    if (error instanceof ExistingBrowserError) throw error
    if (error instanceof Error && error.message.startsWith('Playwright extension did not connect within'))
      throw new ExistingBrowserError(
        'Sky’s Brave connection timed out. Repairing or reinstalling the Playwright Extension can reset its token. Update the connection in Settings → Browser Automation, then retry. Your browser task has not started.',
      )
    throw new ExistingBrowserError(
      'Sky could not connect to your Brave browser. Open Brave with the Playwright extension enabled in the connected profile. If its token changed, reconnect in Settings → Browser Automation. Your browser task has not started.',
    )
  } finally {
    await launcher?.close().catch(() => {})
    if (previousToken === undefined) delete process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN
    else process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN = previousToken
  }
}

/** The tab session the pinned in-process client already holds for an owned page. */
function attachedSession(page: Page): PageProtocol & { removeAllListeners(event: string): void } {
  const internal = page as unknown as {
    _connection: {
      toImpl(page: Page): {
        delegate: { _mainFrameSession: { _client: PageProtocol & { removeAllListeners(event: string): void } } }
      }
    }
  }
  return internal._connection.toImpl(page).delegate._mainFrameSession._client
}

async function existingPageProtocol(page: Page): Promise<PageProtocol> {
  // chrome.debugger forbids Target.attachToBrowserTarget, which newCDPSession
  // requires. Use the already-attached tab session from the pinned in-process
  // client. Sky owns Fetch interception here, including redirect checks and
  // response streams; Playwright routing must not also consume these events.
  const protocol = attachedSession(page)
  protocol.removeAllListeners('Fetch.requestPaused')
  return protocol
}

async function restoreWindowIfMinimized(page: Page): Promise<void> {
  try {
    const session = attachedSession(page)
    const { windowId } = (await session.send('Browser.getWindowForTarget')) as { windowId?: number }
    if (typeof windowId !== 'number') return
    const { bounds } = (await session.send('Browser.getWindowBounds', { windowId })) as {
      bounds?: { windowState?: string }
    }
    if (bounds?.windowState === 'minimized') {
      await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
    }
  } catch {
    // Window bounds are best-effort; foregrounding continues even if unsupported.
  }
}

/**
 * A task window the person cannot see, a minimized one for instance, hides its
 * page: no animation frames, so every click waits out Playwright's actionability
 * check and fails. Playwright's extension relay connects without its usual page
 * defaults, focus emulation among them. On for the owned task tab only, it keeps
 * that page rendering while the person works elsewhere; their own tabs are never
 * touched.
 */
async function keepRendering(page: Page): Promise<void> {
  await attachedSession(page)
    .send('Emulation.setFocusEmulationEnabled', { enabled: true })
    .catch(() => {})
}
