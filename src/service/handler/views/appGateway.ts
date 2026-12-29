import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import type { GuestAppServers } from '#lib/agents/appServers.ts'
import type { Tailnet } from '#lib/tailscale/identity.ts'
import type { HostedApp } from '#lib/views/apps.ts'
import { throughTailnet } from '../localRequest.ts'

export const appPrefix = '/_sky-app/'
const bridge = 'x-sky-app-bridge'
const allowed = ['accept', 'content-type', 'if-match', 'if-none-match', 'range', 'last-event-id']
const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
const responseHeaders = ['content-type', 'content-range', 'accept-ranges', 'etag', 'last-modified']
type Session = { key: string; registration: string; port: number; origin: string; app: HostedApp; touched: number }
type GatewayHost = {
  identity(): unknown
  requireOwner(): void
  withAgent(key: string, check: (record: Pick<Session, 'registration' | 'port'>) => Promise<boolean>): Promise<boolean>
}
type Route = { url: string; base?: string; health?: boolean }

function privateHeaders(base?: string) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  if (base) {
    // A sandboxed frame has an opaque origin. Its unguessable URL is scoped to this one application.
    headers.set('Access-Control-Allow-Origin', 'null')
    headers.set('Access-Control-Allow-Methods', methods.join(', '))
    headers.set('Access-Control-Allow-Headers', allowed.join(', '))
    headers.set('Access-Control-Expose-Headers', 'etag, content-range')
    headers.set(
      'Content-Security-Policy',
      [
        'sandbox allow-scripts',
        "default-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'",
        "script-src 'unsafe-inline' " + base,
        "style-src 'unsafe-inline' " + base,
        'img-src data: blob: ' + base,
        'font-src data: ' + base,
        'media-src blob: ' + base,
        'connect-src ' + base + ' ' + base.replace(/^http/, 'ws'),
      ].join('; '),
    )
  }
  return headers
}

function offline(base?: string) {
  return new Response('This app is offline. Reconnect from Sky when its agent is running.', {
    status: 503,
    headers: privateHeaders(base),
  })
}

async function forward(request: Request, route: Route) {
  const { url, base } = route
  const headers = new Headers()
  if (base) headers.set(bridge, '1')
  for (const key of allowed) {
    const value = request.headers.get(key)
    if (value) headers.set(key, value)
  }
  const controller = new AbortController()
  // Before the headers arrive, cancel the connection on disconnect. After that, the HTTP
  // adapter cancels the returned stream itself, including a normally closed EventSource.
  const abort = () => controller.abort()
  request.signal.addEventListener('abort', abort, { once: true })
  try {
    request.signal.throwIfAborted()
    const upstream = await fetch(url, {
      method: request.method,
      headers,
      body: request.body,
      redirect: 'manual',
      signal: controller.signal,
    })
    // Never give the frame a path out of the gateway or relay Set-Cookie, CORS, or authentication headers.
    if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
      await upstream.body?.cancel()
      return new Response('App redirects are unavailable.', { status: 502, headers: privateHeaders(base) })
    }
    const out = privateHeaders(base)
    for (const key of responseHeaders) {
      const value = upstream.headers.get(key)
      if (value) out.set(key, value)
    }
    return new Response(upstream.body, { status: upstream.status, headers: out })
  } catch {
    return offline(base)
  } finally {
    request.signal.removeEventListener('abort', abort)
  }
}

// Terminate both handshakes here. An app never receives the browser's credentials, and its upgrade
// response cannot set cookies or choose arbitrary response headers on the owner's origin.
function link(socket: WebSocket, route: Route) {
  const remote = new WebSocket(route.url.replace(/^http/, 'ws'), socket.protocol ? [socket.protocol] : [], {
    headers: route.base ? { [bridge]: '1' } : {},
    handshakeTimeout: 10_000,
    followRedirects: false,
  })
  const limit = 8 * 1024 * 1024
  let buffered = 0
  const pending: Array<() => void> = []
  const close = () => {
    socket.terminate()
    remote.terminate()
  }
  for (const [source, target] of [
    [socket, remote],
    [remote, socket],
  ]) {
    source.on('error', close)
    source.on('close', (code, reason) => {
      if (target.readyState === WebSocket.CONNECTING) target.terminate()
      else if (target.readyState === WebSocket.OPEN) {
        if (code === 1000 || (code >= 3000 && code <= 4999)) target.close(code, reason)
        else target.close()
      }
    })
    source.on('message', (data, binary) => {
      const send = () => {
        if (target.bufferedAmount > limit) return close()
        if (target.readyState === WebSocket.OPEN) target.send(data, { binary })
      }
      if (target.readyState !== WebSocket.CONNECTING) return send()
      buffered += Array.isArray(data) ? data.reduce((sum, item) => sum + item.length, 0) : data.byteLength
      if (buffered > limit) return close()
      pending.push(send)
    })
  }
  remote.once('open', () => {
    for (const send of pending.splice(0)) send()
  })
}

export function createAppGateway(host: GatewayHost, guest?: GuestAppServers, tailnet?: () => Promise<Tailnet | null>) {
  const sessions = new Map<string, Session>()
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false })
  const lifetime = 30 * 60_000

  function open(origin: string, owner: Pick<Session, 'key' | 'registration'>, port: number, app: HostedApp) {
    host.requireOwner()
    const now = performance.now()
    for (const [token, session] of sessions) if (now - session.touched >= lifetime) sessions.delete(token)
    // A separate capability per frame, bound to the verified port and the guest's current process generation.
    const token = randomBytes(32).toString('hex')
    sessions.set(token, { ...owner, origin, port, app, touched: now })
    return appPrefix + token + '/'
  }

  async function resolve(request: Request, socket: boolean): Promise<Route | undefined> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(appPrefix)) return
    const path = url.pathname.slice(appPrefix.length)
    const origin = request.headers.get('origin')
    if (guest) {
      if (
        !host.identity() ||
        url.hostname !== '127.0.0.1' ||
        origin ||
        request.headers.has('sec-fetch-site') ||
        request.headers.get(bridge) !== '1'
      )
        return
      const match = /^([a-z0-9-]+)\/([a-f0-9]{64})(\/.*)?$/.exec(path)
      if (!match) return
      const [, slug, revision, suffix] = match
      if (!suffix && request.method === 'HEAD') await guest.get(slug)
      const port = guest.port(slug, revision)
      if (!port) return
      return { url: 'http://127.0.0.1:' + port + (suffix ?? '/') + url.search, health: !suffix }
    }

    if (host.identity() || (origin && origin !== 'null' && origin !== url.origin)) return
    if (socket && origin !== 'null') return
    const match = /^([a-f0-9]{64})(\/.*)?$/.exec(path)
    if (!match) return
    const [, token, suffix] = match
    const session = sessions.get(token)
    if (!session || session.origin !== url.origin || performance.now() - session.touched >= lifetime) return
    const { key, registration, port, app } = session
    const current = await host.withAgent(
      key,
      async (record) => record.registration === registration && record.port === port,
    )
    if (!current) return
    session.touched = performance.now()
    return {
      base: session.origin + appPrefix + token + '/',
      url: 'http://127.0.0.1:' + port + appPrefix + app.slug + '/' + app.revision + (suffix ?? '') + url.search,
      health: !suffix,
    }
  }
  async function http(request: Request) {
    const route = await resolve(request, false).catch(() => undefined)
    if (!route) return offline()
    if (route.health) {
      if (request.method !== 'HEAD') return offline()
      if (guest) return new Response(null, { status: 204 })
    }
    if (request.method === 'OPTIONS' && route.base)
      return new Response(null, { status: 204, headers: privateHeaders(route.base) })
    if (!methods.includes(request.method)) return new Response(null, { status: 405 })
    return forward(request, route)
  }
  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const fail = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    try {
      const request = new Request('http://' + req.headers.host + req.url, { headers: req.headers as HeadersInit })
      const route = await resolve(await throughTailnet(request, tailnet), true)
      if (!route || route.health || socket.destroyed) return fail()
      sockets.handleUpgrade(req, socket, head, (ws) => link(ws, route))
    } catch {
      fail()
    }
  }
  return {
    guest,
    open,
    http,
    upgrade,
    close() {
      sessions.clear()
      for (const socket of sockets.clients) socket.terminate()
      sockets.close()
      guest?.close()
    },
  }
}

export type AppGateway = ReturnType<typeof createAppGateway>
