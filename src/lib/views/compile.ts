import { createHash } from 'node:crypto'
import type { BunPlugin } from 'bun'
import { REACT_NAMED_EXPORTS, SKY_VIEW_EXPORTS } from './exports.ts'

export type CompileViewResult = { ok: true; compiled: string; hash: string } | { ok: false; error: string }

const VIRTUAL_BOOTSTRAP = '/sky-view/bootstrap.tsx'
const VIRTUAL_VIEW = '/sky-view/View.tsx'

const REACT_SHIM = [
  'const __react = globalThis.__SKY_VIEW_MODULES__?.react;',
  'export default __react;',
  ...REACT_NAMED_EXPORTS.map((name) => `export const ${name} = __react.${name};`),
].join('\n')

const JSX_RUNTIME_SHIM = [
  'const __jsx = globalThis.__SKY_VIEW_MODULES__?.jsxRuntime;',
  'export const jsx = __jsx.jsx;',
  'export const jsxs = __jsx.jsxs;',
  'export const jsxDEV = __jsx.jsxDEV ?? __jsx.jsx;',
  'export const Fragment = __jsx.Fragment;',
].join('\n')

const SKY_VIEW_SHIM = [
  'const __kit = globalThis.__SKY_VIEW_MODULES__?.skyView;',
  ...SKY_VIEW_EXPORTS.map((name) => `export const ${name} = __kit.${name};`),
].join('\n')

const BOOTSTRAP_SOURCE = `import View from '${VIRTUAL_VIEW}'
if (typeof View !== 'function') {
  throw new Error('View.tsx must export a default React function component.')
}
globalThis.__SKY_MOUNT_VIEW__(View)
`

const MAX_CACHE_ENTRIES = 128
const MAX_CACHE_BYTES = 32 * 1024 * 1024
const cache = new Map<string, { result: CompileViewResult; bytes: number }>()
let cachedBytes = 0

function resultBytes(result: CompileViewResult): number {
  return Buffer.byteLength(result.ok ? result.compiled : result.error, 'utf8')
}

function remember(key: string, result: CompileViewResult): CompileViewResult {
  const bytes = resultBytes(result)
  if (bytes > MAX_CACHE_BYTES) return result
  const existing = cache.get(key)
  if (existing) {
    cachedBytes -= existing.bytes
    cache.delete(key)
  }
  while (cache.size >= MAX_CACHE_ENTRIES || (cachedBytes + bytes > MAX_CACHE_BYTES && cache.size > 0)) {
    const oldestKey = cache.keys().next().value
    if (!oldestKey) break
    const oldest = cache.get(oldestKey)
    cache.delete(oldestKey)
    if (oldest) cachedBytes -= oldest.bytes
  }
  cache.set(key, { result, bytes })
  cachedBytes += bytes
  return result
}

function formatBuildFailure(error: unknown): string {
  if (error instanceof AggregateError) {
    return error.errors
      .map((item) => (item instanceof Error ? item.message : String(item)))
      .slice(0, 6)
      .join('\n')
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * Compile untrusted agent TSX strictly in memory against the allowlisted `react` and `@sky/view` shims.
 *
 * Never reads files from disk, never resolves packages or URLs, and returns structured errors so an
 * agent can fix syntax or import mistakes before presenting a view to the owner.
 */
export async function compileView(code: string): Promise<CompileViewResult> {
  const trimmed = code.trim()
  if (!trimmed) return { ok: false, error: 'View code cannot be empty.' }

  const digest = createHash('sha256').update(trimmed).digest('hex')
  const cached = cache.get(digest)
  if (cached) return cached.result

  let disallowedImport: string | null = null

  const allowlistPlugin: BunPlugin = {
    name: 'sky-view-allowlist',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.path === VIRTUAL_BOOTSTRAP || args.path === VIRTUAL_VIEW) {
          return undefined
        }
        if (args.path === 'react') return { path: 'react', namespace: 'sky-shim' }
        if (args.path === 'react/jsx-runtime' || args.path === 'react/jsx-dev-runtime') {
          return { path: 'jsx-runtime', namespace: 'sky-shim' }
        }
        if (args.path === '@sky/view') return { path: '@sky/view', namespace: 'sky-shim' }
        disallowedImport = args.path
        throw new Error(`Disallowed import "${args.path}". Views may only import from "react" and "@sky/view".`)
      })

      build.onLoad({ filter: /.*/, namespace: 'sky-shim' }, (args) => {
        if (args.path === 'react') return { loader: 'js', contents: REACT_SHIM }
        if (args.path === 'jsx-runtime') return { loader: 'js', contents: JSX_RUNTIME_SHIM }
        if (args.path === '@sky/view') return { loader: 'js', contents: SKY_VIEW_SHIM }
        return undefined
      })
    },
  }

  try {
    const result = await Bun.build({
      entrypoints: [VIRTUAL_BOOTSTRAP],
      files: {
        [VIRTUAL_BOOTSTRAP]: BOOTSTRAP_SOURCE,
        [VIRTUAL_VIEW]: trimmed,
      },
      target: 'browser',
      format: 'iife',
      minify: true,
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [allowlistPlugin],
    })

    if (!result.success) {
      const detail = disallowedImport
        ? `Disallowed import "${disallowedImport}". Views may only import from "react" and "@sky/view".`
        : result.logs
            .map((log) => log.message || String(log))
            .slice(0, 6)
            .join('\n') || 'Failed to compile view.'
      return remember(digest, { ok: false, error: detail })
    }

    const compiled = (await result.outputs[0]?.text()) ?? ''
    if (!compiled.trim()) {
      return remember(digest, { ok: false, error: 'Compiled view output was empty.' })
    }
    return remember(digest, { ok: true, compiled, hash: digest })
  } catch (error) {
    const detail = disallowedImport
      ? `Disallowed import "${disallowedImport}". Views may only import from "react" and "@sky/view".`
      : formatBuildFailure(error)
    return remember(digest, { ok: false, error: detail })
  }
}

/** Escape inline script body safely for embedding inside an HTML `<script>` tag. */
export function escapeInlineScript(js: string): string {
  return js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')
}
