/**
 * Exports a live 16:9 slide stage into a self-contained standalone SVG:
 * - Resolves CSS custom properties (`var(--chart-1)`, `var(--bklit-*)`, `var(--slide-*)`) into
 *   concrete computed RGB/numeric attributes so Preview, Safari, and Figma never fall back to black.
 * - Preserves animated SVG geometry and strips reveal dashoffsets so bars, lines, and ribbons export complete.
 * - Captures slide surfaces, cards, typography, and chart axis ticks as native `<text>` elements.
 */

const SVG_NS = 'http://www.w3.org/2000/svg'

const PRESENTATION_MAP: Array<[string, keyof CSSStyleDeclaration]> = [
  ['fill', 'fill'],
  ['fill-opacity', 'fillOpacity'],
  ['fill-rule', 'fillRule'],
  ['stroke', 'stroke'],
  ['stroke-width', 'strokeWidth'],
  ['stroke-opacity', 'strokeOpacity'],
  ['stroke-dasharray', 'strokeDasharray'],
  ['stroke-dashoffset', 'strokeDashoffset'],
  ['stroke-linecap', 'strokeLinecap'],
  ['stroke-linejoin', 'strokeLinejoin'],
  ['opacity', 'opacity'],
  ['stop-color', 'stopColor'],
  ['stop-opacity', 'stopOpacity'],
  ['font-family', 'fontFamily'],
  ['font-size', 'fontSize'],
  ['font-weight', 'fontWeight'],
  ['letter-spacing', 'letterSpacing'],
  ['text-anchor', 'textAnchor'],
  ['dominant-baseline', 'dominantBaseline'],
]

function stripPx(val: string): string {
  return val.endsWith('px') ? val.slice(0, -2) : val
}

function isRevealDash(dasharray: string, dashoffset: string): boolean {
  const offset = Math.abs(parseFloat(dashoffset) || 0)
  if (offset < 0.5) return false
  const firstDash = parseFloat(dasharray.split(/[,\s]+/)[0] ?? '0') || 0
  return firstDash >= 40
}

function inlineSvgSubtree(liveRoot: SVGSVGElement): SVGGElement {
  const cloneRoot = liveRoot.cloneNode(true) as SVGSVGElement
  const liveNodes = [liveRoot, ...Array.from(liveRoot.querySelectorAll('*'))]
  const cloneNodes = [cloneRoot, ...Array.from(cloneRoot.querySelectorAll('*'))]

  for (let i = 0; i < liveNodes.length; i++) {
    const live = liveNodes[i]!
    const clone = cloneNodes[i]!
    const tag = live.tagName.toLowerCase()
    const cs = getComputedStyle(live)

    if (cs.display === 'none' || cs.visibility === 'hidden') {
      clone.setAttribute('display', 'none')
      continue
    }

    if (tag === 'stop') {
      if (cs.stopColor) clone.setAttribute('stop-color', cs.stopColor)
      if (cs.stopOpacity) clone.setAttribute('stop-opacity', cs.stopOpacity)
    } else if (
      tag !== 'defs' &&
      tag !== 'lineargradient' &&
      tag !== 'radialgradient' &&
      tag !== 'pattern' &&
      tag !== 'mask' &&
      tag !== 'clippath'
    ) {
      if (tag === 'rect') {
        const cx = parseFloat(cs.x)
        const cy = parseFloat(cs.y)
        const cw = parseFloat(cs.width)
        const ch = parseFloat(cs.height)
        if (Number.isFinite(cx)) clone.setAttribute('x', String(cx))
        if (Number.isFinite(cy)) clone.setAttribute('y', String(cy))
        if (Number.isFinite(cw) && cw > 0) clone.setAttribute('width', String(cw))
        if (Number.isFinite(ch) && ch > 0) clone.setAttribute('height', String(ch))
      } else if (tag === 'circle') {
        const cx = parseFloat(cs.cx)
        const cy = parseFloat(cs.cy)
        const cr = parseFloat(cs.r)
        if (Number.isFinite(cx)) clone.setAttribute('cx', String(cx))
        if (Number.isFinite(cy)) clone.setAttribute('cy', String(cy))
        if (Number.isFinite(cr) && cr > 0) clone.setAttribute('r', String(cr))
      }

      const revealDash = isRevealDash(cs.strokeDasharray ?? '', cs.strokeDashoffset ?? '')

      for (const [attr, prop] of PRESENTATION_MAP) {
        if (attr === 'stop-color' || attr === 'stop-opacity') continue
        if (revealDash && (attr === 'stroke-dasharray' || attr === 'stroke-dashoffset')) {
          clone.removeAttribute(attr)
          continue
        }

        const existingAttr = live.getAttribute(attr)
        let computedVal = String(cs[prop] ?? '')

        if (attr === 'opacity' && parseFloat(computedVal) < 0.12) {
          computedVal = '1'
        }

        if ((attr === 'fill' || attr === 'stroke') && existingAttr && existingAttr.startsWith('url(')) {
          clone.setAttribute(attr, existingAttr)
          continue
        }
        if ((attr === 'fill' || attr === 'stroke') && computedVal.startsWith('url(')) {
          const hashIdx = computedVal.indexOf('#')
          if (hashIdx !== -1) {
            const idPart = computedVal.slice(hashIdx).replace(/["')]+$/, '')
            clone.setAttribute(attr, `url(${idPart})`)
            continue
          }
        }

        if (computedVal && computedVal !== 'none' && computedVal !== 'normal' && computedVal !== 'auto') {
          if (attr === 'stroke-width' && (cs.stroke === 'none' || !cs.stroke)) continue
          if (attr === 'stroke-dashoffset' && parseFloat(computedVal) === 0) {
            clone.removeAttribute('stroke-dashoffset')
            continue
          }
          if (
            (attr === 'font-family' || attr === 'font-size' || attr === 'font-weight' || attr === 'text-anchor') &&
            tag !== 'text' &&
            tag !== 'tspan'
          ) {
            continue
          }
          clone.setAttribute(attr, attr === 'stroke-width' ? stripPx(computedVal) : computedVal)
        } else if (attr === 'fill' && computedVal === 'none') {
          clone.setAttribute('fill', 'none')
        } else if (attr === 'stroke' && computedVal === 'none') {
          clone.setAttribute('stroke', 'none')
        }
      }

      const clipAttr = clone.getAttribute('clip-path')
      if (clipAttr && clipAttr.includes('reveal')) {
        clone.removeAttribute('clip-path')
      }

      const cssTransform = cs.transform
      if (cssTransform && cssTransform !== 'none' && !clone.getAttribute('transform')) {
        const m = cssTransform.match(/^matrix\(([^)]+)\)$/)
        const vals = m ? m[1]!.split(',').map((n) => parseFloat(n.trim())) : null
        const isCollapsedScale = vals && vals.length === 6 && (Math.abs(vals[0]!) < 0.1 || Math.abs(vals[3]!) < 0.1)
        if (!isCollapsedScale) {
          clone.setAttribute('transform', cssTransform)
        }
      }
    }

    clone.removeAttribute('class')
    clone.removeAttribute('style')
  }

  const group = document.createElementNS(SVG_NS, 'g')
  while (cloneRoot.firstChild) {
    group.appendChild(cloneRoot.firstChild)
  }
  return group
}

function addTextNode(
  parent: SVGElement,
  text: string,
  x: number,
  y: number,
  cs: CSSStyleDeclaration,
  textAnchor: 'start' | 'middle' | 'end' = 'start',
) {
  let clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return
  if (cs.textTransform === 'uppercase') clean = clean.toUpperCase()
  const el = document.createElementNS(SVG_NS, 'text')
  el.setAttribute('x', x.toFixed(1))
  el.setAttribute('y', y.toFixed(1))
  el.setAttribute('fill', cs.color)
  el.setAttribute('font-family', cs.fontFamily)
  el.setAttribute('font-size', cs.fontSize)
  el.setAttribute('font-weight', cs.fontWeight)
  if (cs.letterSpacing && cs.letterSpacing !== 'normal') {
    el.setAttribute('letter-spacing', cs.letterSpacing)
  }
  if (cs.opacity && cs.opacity !== '1') {
    el.setAttribute('opacity', cs.opacity)
  }
  el.setAttribute('text-anchor', textAnchor)
  el.textContent = clean
  parent.appendChild(el)
}

export function buildStandaloneSlideSvg(stageEl: HTMLElement): string {
  const stageRect = stageEl.getBoundingClientRect()
  const width = Math.max(1, Math.round(stageRect.width))
  const height = Math.max(1, Math.round(stageRect.height))
  const stageCs = getComputedStyle(stageEl)

  const out = document.createElementNS(SVG_NS, 'svg')
  out.setAttribute('xmlns', SVG_NS)
  out.setAttribute('width', String(width))
  out.setAttribute('height', String(height))
  out.setAttribute('viewBox', `0 0 ${width} ${height}`)

  const defs = document.createElementNS(SVG_NS, 'defs')
  out.appendChild(defs)

  const bgRect = document.createElementNS(SVG_NS, 'rect')
  bgRect.setAttribute('x', '0')
  bgRect.setAttribute('y', '0')
  bgRect.setAttribute('width', String(width))
  bgRect.setAttribute('height', String(height))
  bgRect.setAttribute('rx', '20')
  bgRect.setAttribute('fill', stageCs.backgroundColor || '#ffffff')
  out.appendChild(bgRect)

  if (stageEl.classList.contains('theme-keynote')) {
    const grad = document.createElementNS(SVG_NS, 'radialGradient')
    grad.setAttribute('id', 'sky-export-ambient')
    grad.setAttribute('cx', '75%')
    grad.setAttribute('cy', '20%')
    grad.setAttribute('r', '55%')
    const s1 = document.createElementNS(SVG_NS, 'stop')
    s1.setAttribute('offset', '0%')
    s1.setAttribute('stop-color', '#7db4f0')
    s1.setAttribute('stop-opacity', '0.14')
    const s2 = document.createElementNS(SVG_NS, 'stop')
    s2.setAttribute('offset', '100%')
    s2.setAttribute('stop-color', '#7db4f0')
    s2.setAttribute('stop-opacity', '0')
    grad.appendChild(s1)
    grad.appendChild(s2)
    defs.appendChild(grad)

    const glowRect = document.createElementNS(SVG_NS, 'rect')
    glowRect.setAttribute('x', '0')
    glowRect.setAttribute('y', '0')
    glowRect.setAttribute('width', String(width))
    glowRect.setAttribute('height', String(height))
    glowRect.setAttribute('rx', '20')
    glowRect.setAttribute('fill', 'url(#sky-export-ambient)')
    out.appendChild(glowRect)
  }

  const cardSelectors = '.sky-slide-kpi-box, .sky-vk-metrics, .sky-vk-ring-card, .sky-vk-option, .sky-vk-order'
  for (const card of Array.from(stageEl.querySelectorAll<HTMLElement>(cardSelectors))) {
    const r = card.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    const cs = getComputedStyle(card)
    const rect = document.createElementNS(SVG_NS, 'rect')
    rect.setAttribute('x', (r.left - stageRect.left).toFixed(1))
    rect.setAttribute('y', (r.top - stageRect.top).toFixed(1))
    rect.setAttribute('width', r.width.toFixed(1))
    rect.setAttribute('height', r.height.toFixed(1))
    rect.setAttribute('rx', String(parseFloat(cs.borderRadius) || 14))
    rect.setAttribute('fill', cs.backgroundColor)
    if (parseFloat(cs.borderTopWidth) > 0) {
      rect.setAttribute('stroke', cs.borderTopColor)
      rect.setAttribute('stroke-width', stripPx(cs.borderTopWidth))
    }
    out.appendChild(rect)
  }

  for (const svg of Array.from(stageEl.querySelectorAll<SVGSVGElement>('svg'))) {
    const r = svg.getBoundingClientRect()
    if (r.width < 40 || r.height < 40) continue
    const dx = r.left - stageRect.left
    const dy = r.top - stageRect.top
    const group = inlineSvgSubtree(svg)
    group.setAttribute('transform', `translate(${dx.toFixed(1)}, ${dy.toFixed(1)})`)
    out.appendChild(group)
  }

  const walker = document.createTreeWalker(stageEl, NodeFilter.SHOW_TEXT)
  let textNode: Node | null
  while ((textNode = walker.nextNode())) {
    const rawText = textNode.textContent?.trim()
    if (!rawText) continue
    const parentEl = textNode.parentElement
    if (!parentEl) continue
    if (parentEl.closest('svg')) continue
    if (parentEl.closest('.sky-slide-stage-hotspot')) continue
    if (parentEl.closest('button.mantine-Button-root')) continue
    const cs = getComputedStyle(parentEl)
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) continue

    const range = document.createRange()
    range.selectNodeContents(textNode)
    const r = range.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue

    const fontSize = parseFloat(cs.fontSize) || 14
    const x = r.left - stageRect.left
    const y = r.top - stageRect.top + fontSize * 0.82
    addTextNode(out, rawText, x, y, cs, 'start')
  }

  const progressFill = stageEl.querySelector<HTMLElement>('.sky-slide-progress-fill')
  if (progressFill) {
    const pr = progressFill.getBoundingClientRect()
    const pcs = getComputedStyle(progressFill)
    const bar = document.createElementNS(SVG_NS, 'rect')
    bar.setAttribute('x', '0')
    bar.setAttribute('y', String(height - 3))
    bar.setAttribute('width', pr.width.toFixed(1))
    bar.setAttribute('height', '3')
    bar.setAttribute('fill', pcs.backgroundColor)
    out.appendChild(bar)
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(out)}`
}
