import { useComputedColorScheme } from '@mantine/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ViewDraftAnswer, ViewInspectorDetail } from '#lib/views/schema.ts'
import { ViewInspectorDrawer } from './ViewInspectorDrawer.tsx'
import './ViewFrame.css'

export interface CompiledViewPayload {
  compiled: string
  data: Record<string, unknown>
  photos: Record<string, { src: string; alt?: string }>
  title?: string
}

interface RuntimeBundle {
  js: string
  css: string
}

let cachedRuntime: Promise<RuntimeBundle> | null = null

function loadRuntimeBundle(): Promise<RuntimeBundle> {
  if (!cachedRuntime) {
    cachedRuntime = Promise.all([
      fetch('/_assets/viewRuntime.js').then((r) => {
        if (!r.ok) throw new Error('Could not load view runtime script.')
        return r.text()
      }),
      fetch('/_assets/viewRuntime.css').then((r) => {
        if (!r.ok) throw new Error('Could not load view runtime stylesheet.')
        return r.text()
      }),
    ]).then(([js, css]) => ({ js, css }))
    cachedRuntime.catch(() => {
      cachedRuntime = null
    })
  }
  return cachedRuntime
}

function escapeScriptBody(js: string): string {
  return js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')
}

function escapeStyleBody(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style')
}

function buildSrcDoc(runtime: RuntimeBundle, compiled: string, colorScheme: 'light' | 'dark'): string {
  // Strict zero-egress CSP: no network requests, no same-origin access, no eval, no forms.
  const csp =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';"
  return `<!doctype html>
<html lang="en" data-mantine-color-scheme="${colorScheme}">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <style>${escapeStyleBody(runtime.css)}</style>
  </head>
  <body>
    <div id="root"></div>
    <script>${escapeScriptBody(runtime.js)}</script>
    <script>${escapeScriptBody(compiled)}</script>
  </body>
</html>`
}

export interface ViewFrameProps {
  /** Host API GET endpoint returning `CompiledViewPayload` (JSON). Mutually exclusive with `compileInput`. */
  endpoint?: string
  /** Inline Chat view payload compiled via `POST /apps/_api/compile`. */
  compileInput?: { title?: string; code: string; data?: string }
  title?: string
  onAnswerChange?: (answer: ViewDraftAnswer | null) => void
  onUnavailable?: (reason: string) => void
}

/**
 * Renders a compiled agent React view inside an opaque-origin sandboxed `<iframe>` (`sandbox="allow-scripts"`).
 *
 * The iframe cannot access Sky's DOM, cookies, storage, or HTTP endpoints, and cannot issue outbound network
 * requests. It communicates solely via validated `postMessage` events (`answer`, `inspect`, `resize`).
 */
export function ViewFrame({ endpoint, compileInput, title, onAnswerChange, onUnavailable }: ViewFrameProps) {
  const colorScheme = useComputedColorScheme('light', { getInitialValueInEffect: true })
  const [bundle, setBundle] = useState<{ runtime: RuntimeBundle; payload: CompiledViewPayload } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [height, setHeight] = useState<number>(280)
  const [inspector, setInspector] = useState<ViewInspectorDetail | null>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const initialSchemeRef = useRef(colorScheme)
  const schemeRef = useRef(colorScheme)
  schemeRef.current = colorScheme
  const onAnswerChangeRef = useRef(onAnswerChange)
  onAnswerChangeRef.current = onAnswerChange
  const onUnavailableRef = useRef(onUnavailable)
  onUnavailableRef.current = onUnavailable
  const compileKey = compileInput
    ? JSON.stringify([compileInput.title ?? '', compileInput.code, compileInput.data ?? ''])
    : ''

  useEffect(() => {
    let active = true
    setBundle(null)
    setError(null)
    onAnswerChangeRef.current?.(null)

    const fetchCompiled = (): Promise<CompiledViewPayload> => {
      if (compileInput) {
        return fetch('/apps/_api/compile', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(compileInput.title && { title: compileInput.title }),
            code: compileInput.code,
            ...(compileInput.data !== undefined && { data: compileInput.data }),
          }),
        }).then(async (response) => {
          const json = await response.json().catch(() => null)
          if (!response.ok || !json || typeof json.compiled !== 'string') {
            throw new Error(json?.message || 'Interactive view unavailable.')
          }
          return json as CompiledViewPayload
        })
      }
      if (!endpoint) return Promise.reject(new Error('No view source provided.'))
      return fetch(endpoint, { cache: 'no-store' }).then(async (response) => {
        const json = await response.json().catch(() => null)
        if (!response.ok || !json || typeof json.compiled !== 'string') {
          throw new Error(json?.message || 'Interactive view unavailable.')
        }
        return json as CompiledViewPayload
      })
    }

    Promise.all([loadRuntimeBundle(), fetchCompiled()])
      .then(([runtime, payload]) => {
        if (!active) return
        initialSchemeRef.current = schemeRef.current
        setBundle({ runtime, payload })
      })
      .catch((err) => {
        if (!active) return
        const message = err instanceof Error ? err.message : 'Interactive view unavailable.'
        setError(message)
        onUnavailableRef.current?.(message)
      })

    return () => {
      active = false
    }
  }, [endpoint, compileKey])

  const srcDoc = useMemo(() => {
    if (!bundle) return undefined
    return buildSrcDoc(bundle.runtime, bundle.payload.compiled, initialSchemeRef.current)
  }, [bundle])

  useEffect(() => {
    if (!bundle) return
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow
      if (!frameWindow || event.source !== frameWindow) return
      const msg = event.data as Record<string, unknown> | null
      if (!msg || typeof msg !== 'object') return

      if (msg.type === 'sky-view:ready') {
        frameWindow.postMessage(
          {
            type: 'sky-view:init',
            colorScheme: schemeRef.current,
            data: bundle.payload.data ?? {},
            photos: bundle.payload.photos ?? {},
          },
          '*',
        )
        return
      }
      if (msg.type === 'sky-view:resize' && typeof msg.height === 'number' && Number.isFinite(msg.height)) {
        setHeight(Math.max(120, Math.min(2400, Math.ceil(msg.height))))
        return
      }
      if (msg.type === 'sky-view:answer') {
        const parsed = ViewDraftAnswer.safeParse(msg.answer)
        if (parsed.success) onAnswerChangeRef.current?.(parsed.data)
        return
      }
      if (msg.type === 'sky-view:clear-answer') {
        onAnswerChangeRef.current?.(null)
        return
      }
      if (msg.type === 'sky-view:inspect') {
        const parsed = ViewInspectorDetail.safeParse(msg.detail)
        if (parsed.success) setInspector(parsed.data)
        return
      }
      if (msg.type === 'sky-view:error' && typeof msg.message === 'string') {
        setError(msg.message)
        onUnavailableRef.current?.(msg.message)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [bundle])

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'sky-view:theme', colorScheme }, '*')
  }, [colorScheme])

  if (error) {
    return (
      <p className="sky-view-fallback" role="status">
        Interactive view couldn’t load ({error}). Showing the plain summary instead.
      </p>
    )
  }

  return (
    <div className="sky-view-frame-wrap">
      {!bundle && (
        <div className="sky-view-loading" role="status">
          Loading interactive view…
        </div>
      )}
      {srcDoc && (
        <iframe
          ref={iframeRef}
          className="sky-view-iframe"
          title={title || bundle?.payload.title || 'Interactive agent view'}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          style={{ height }}
        />
      )}
      <ViewInspectorDrawer detail={inspector} onClose={() => setInspector(null)} />
    </div>
  )
}
