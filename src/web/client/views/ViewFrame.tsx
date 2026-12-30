import { useComputedColorScheme } from '@mantine/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AppChoice, type ChoiceState } from '#lib/views/decisions.ts'
import type { DeckEdits } from '#lib/views/deckEdits.ts'
import { type InlineMediaRef, ViewDraftAnswer, ViewInspectorDetail } from '#lib/views/schema.ts'
import type { DeckReport, DeckTheme, ViewRenderMode } from './kit/context.ts'
import { refreshSlideThemes, useSlideThemes } from './slideThemes.ts'
import { ViewInspectorDrawer } from './ViewInspectorDrawer.tsx'
import './ViewFrame.css'

export interface CompiledViewPayload {
  compiled: string
  feedback?: { registration: string; revision: string; workId: string; state?: ChoiceState; offline?: boolean }
  data: Record<string, unknown>
  photos: Record<string, { src: string; alt?: string }>
  title?: string
  deckEdits?: DeckEdits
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

function buildSrcDoc(
  runtime: RuntimeBundle,
  compiled: string,
  colorScheme: 'light' | 'dark',
  reloadKey: number,
): string {
  // Strict zero-egress CSP: no network requests, no same-origin access, no eval, no forms.
  const csp =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';"
  return `<!doctype html>
<!-- r:${reloadKey} -->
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
  compileInput?: {
    title?: string
    code: string
    data?: string
    inlineMedia?: InlineMediaRef[]
    mediaSlug?: string
  }
  /** Increment to refetch `endpoint` in place without unmounting or collapsing the frame height. */
  reloadKey?: number
  title?: string
  renderMode?: ViewRenderMode
  /** Live slide-level overrides (reorder, hide, edited speaker notes) pushed into the iframe without reload. */
  deckEdits?: DeckEdits | null
  deckSync?: {
    index?: number
    theme?: DeckTheme
    sharedState?: Record<string, unknown>
  }
  choices?: Record<string, string>
  onChoiceRequest?: (item: AppChoice | null) => void
  onFeedbackTarget?: (target: CompiledViewPayload['feedback']) => void
  onAnswerChange?: (answer: ViewDraftAnswer | null) => void
  onDeckChange?: (report: DeckReport) => void
  onSharedStateChange?: (key: string, value: unknown) => void
  onCloseStage?: () => void
  onUnavailable?: (reason: string) => void
}

function parseDeckReport(raw: unknown): DeckReport | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.index !== 'number' || typeof r.slideCount !== 'number') return null
  if (typeof r.theme !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(r.theme)) return null
  const slides = Array.isArray(r.slides)
    ? r.slides
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s, idx) => ({
          sourceIndex: typeof s.sourceIndex === 'number' ? s.sourceIndex : idx,
          ...(typeof s.kicker === 'string' && { kicker: s.kicker }),
          ...(typeof s.title === 'string' && { title: s.title }),
          notes: Array.isArray(s.notes) ? s.notes.filter((n): n is string => typeof n === 'string') : [],
          ...(s.hidden === true && { hidden: true }),
        }))
    : []
  return {
    ...(typeof r.title === 'string' && { title: r.title }),
    index: r.index,
    slideCount: r.slideCount,
    theme: r.theme,
    slides,
    ...(typeof r.userAction === 'boolean' && { userAction: r.userAction }),
  }
}

/**
 * Renders a compiled agent React view inside an opaque-origin sandboxed `<iframe>` (`sandbox="allow-scripts"`).
 *
 * The iframe cannot access Sky's DOM, cookies, storage, or HTTP endpoints, and cannot issue outbound network
 * requests. It communicates solely via validated `postMessage` events (`answer`, `inspect`, `resize`, `deck`).
 */
export function ViewFrame({
  endpoint,
  compileInput,
  reloadKey = 0,
  title,
  renderMode = 'interactive',
  deckEdits,
  deckSync,
  onAnswerChange,
  onFeedbackTarget,
  choices,
  onChoiceRequest,
  onDeckChange,
  onSharedStateChange,
  onCloseStage,
  onUnavailable,
}: ViewFrameProps) {
  const colorScheme = useComputedColorScheme('light', { getInitialValueInEffect: true })
  const slideThemes = useSlideThemes()
  const themesRef = useRef(slideThemes)
  themesRef.current = slideThemes
  const [bundle, setBundle] = useState<{
    runtime: RuntimeBundle
    payload: CompiledViewPayload
    reloadKey: number
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [height, setHeight] = useState<number>(renderMode === 'presenter-next' ? 200 : 280)
  const [inspector, setInspector] = useState<ViewInspectorDetail | null>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const iframeReadyRef = useRef(false)
  const initialSchemeRef = useRef(colorScheme)
  const schemeRef = useRef(colorScheme)
  schemeRef.current = colorScheme
  const renderModeRef = useRef(renderMode)
  renderModeRef.current = renderMode
  const deckEditsRef = useRef(deckEdits)
  deckEditsRef.current = deckEdits
  const deckSyncRef = useRef(deckSync)
  deckSyncRef.current = deckSync
  const onFeedbackTargetRef = useRef(onFeedbackTarget)
  onFeedbackTargetRef.current = onFeedbackTarget
  const onChoiceRequestRef = useRef(onChoiceRequest)
  onChoiceRequestRef.current = onChoiceRequest
  const choicesRef = useRef(choices)
  choicesRef.current = choices
  const onAnswerChangeRef = useRef(onAnswerChange)
  onAnswerChangeRef.current = onAnswerChange
  const onDeckChangeRef = useRef(onDeckChange)
  onDeckChangeRef.current = onDeckChange
  const onSharedStateChangeRef = useRef(onSharedStateChange)
  onSharedStateChangeRef.current = onSharedStateChange
  const onCloseStageRef = useRef(onCloseStage)
  onCloseStageRef.current = onCloseStage
  const onUnavailableRef = useRef(onUnavailable)
  onUnavailableRef.current = onUnavailable
  const compileKey = compileInput
    ? JSON.stringify([
        compileInput.title ?? '',
        compileInput.code,
        compileInput.data ?? '',
        compileInput.mediaSlug ?? '',
        compileInput.inlineMedia ?? [],
      ])
    : ''

  const prevSourceRef = useRef<string>('')

  useEffect(() => {
    let active = true
    const sourceId = `${endpoint ?? ''}|${compileKey}`
    const isSameSourceReload = prevSourceRef.current === sourceId && sourceId !== '|'
    prevSourceRef.current = sourceId
    iframeReadyRef.current = false
    if (!isSameSourceReload) {
      setBundle(null)
    }
    setError(null)
    onFeedbackTargetRef.current?.(undefined)
    onAnswerChangeRef.current?.(null)
    onChoiceRequestRef.current?.(null)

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
            ...(compileInput.inlineMedia?.length && { inlineMedia: compileInput.inlineMedia }),
            ...(compileInput.mediaSlug && { mediaSlug: compileInput.mediaSlug }),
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

    Promise.all([loadRuntimeBundle(), fetchCompiled(), refreshSlideThemes()])
      .then(([runtime, payload]) => {
        if (!active) return
        initialSchemeRef.current = schemeRef.current
        onFeedbackTargetRef.current?.(payload.feedback)
        // Keep the current document mounted until both its replacement and the matching data are ready.
        setBundle({ runtime, payload, reloadKey })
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
  }, [endpoint, compileKey, reloadKey])

  const srcDoc = useMemo(() => {
    if (!bundle) return undefined
    return buildSrcDoc(bundle.runtime, bundle.payload.compiled, initialSchemeRef.current, bundle.reloadKey)
  }, [bundle])

  useEffect(() => {
    if (!bundle) return
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow
      if (!frameWindow || event.source !== frameWindow) return
      const msg = event.data as Record<string, unknown> | null
      if (!msg || typeof msg !== 'object') return

      if (msg.type === 'sky-view:ready') {
        iframeReadyRef.current = true
        frameWindow.postMessage(
          {
            type: 'sky-view:init',
            colorScheme: schemeRef.current,
            data: bundle.payload.data ?? {},
            choices: choicesRef.current ?? bundle.payload.feedback?.state?.choices ?? {},
            photos: bundle.payload.photos ?? {},
            themes: themesRef.current.themes,
            defaultTheme: themesRef.current.defaultTheme,
            deckEdits: deckEditsRef.current !== undefined ? deckEditsRef.current : (bundle.payload.deckEdits ?? null),
            renderMode: renderModeRef.current,
            ...(deckSyncRef.current?.index !== undefined && { deckIndex: deckSyncRef.current.index }),
            ...(deckSyncRef.current?.theme !== undefined && { deckTheme: deckSyncRef.current.theme }),
            ...(deckSyncRef.current?.sharedState && { sharedState: deckSyncRef.current.sharedState }),
          },
          '*',
        )
        return
      }
      if (msg.type === 'sky-view:resize' && typeof msg.height === 'number' && Number.isFinite(msg.height)) {
        setHeight(Math.max(120, Math.min(2800, Math.ceil(msg.height))))
        return
      }
      if (msg.type === 'sky-view:show-choices') {
        const result = AppChoice.nullable().safeParse(msg.item)
        onChoiceRequestRef.current?.(result.success ? result.data : null)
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
      if (msg.type === 'sky-view:deck') {
        const parsed = parseDeckReport(msg.report)
        if (parsed) onDeckChangeRef.current?.(parsed)
        return
      }
      if (msg.type === 'sky-view:shared-state' && typeof msg.key === 'string') {
        onSharedStateChangeRef.current?.(msg.key, msg.value)
        return
      }
      if (msg.type === 'sky-view:close-stage') {
        onCloseStageRef.current?.()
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
    if (choices && iframeReadyRef.current)
      iframeRef.current?.contentWindow?.postMessage({ type: 'sky-view:choices', choices }, '*')
  }, [choices])

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'sky-view:theme', colorScheme }, '*')
  }, [colorScheme])

  useEffect(() => {
    if (!iframeReadyRef.current) return
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'sky-view:themes',
        themes: slideThemes.themes,
        defaultTheme: slideThemes.defaultTheme,
      },
      '*',
    )
  }, [slideThemes.themes, slideThemes.defaultTheme])

  const deckEditsKey = deckEdits === undefined ? '__uncontrolled__' : JSON.stringify(deckEdits)

  useEffect(() => {
    if (!iframeReadyRef.current || deckEdits === undefined) return
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'sky-view:deck-edits',
        deckEdits,
        ...(deckSyncRef.current?.index !== undefined && { index: deckSyncRef.current.index }),
      },
      '*',
    )
  }, [deckEditsKey])

  const deckSyncKey = deckSync
    ? JSON.stringify([renderMode, deckSync.index, deckSync.theme, deckSync.sharedState ?? {}])
    : renderMode

  useEffect(() => {
    if (!iframeReadyRef.current) return
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'sky-view:deck-sync',
        renderMode,
        ...(deckSync?.index !== undefined && { index: deckSync.index }),
        ...(deckSync?.theme !== undefined && { theme: deckSync.theme }),
        ...(deckSync?.sharedState && { sharedState: deckSync.sharedState }),
      },
      '*',
    )
  }, [deckSyncKey])

  if (error) {
    return (
      <p className="sky-view-fallback" role="status">
        Interactive view couldn’t load ({error}). Showing the plain summary instead.
      </p>
    )
  }

  const isStage = renderMode === 'stage'
  const isPresenter = renderMode === 'presenter-current' || renderMode === 'presenter-next'

  return (
    <div className="sky-view-frame-wrap" data-stage={isStage || undefined} data-presenter={isPresenter || undefined}>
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
          allow={isStage ? 'fullscreen' : undefined}
          srcDoc={srcDoc}
          style={isStage ? undefined : { height }}
        />
      )}
      {!isStage && <ViewInspectorDrawer detail={inspector} onClose={() => setInspector(null)} />}
    </div>
  )
}
