import { useEffect, useState, useLayoutEffect, useMemo, type CSSProperties, type ReactNode } from 'react'
import type { Connection } from '#shared/models/Canvas/mod.ts'
import { worldAt, type Point } from '../../lib/canvas/camera.ts'
import { Canvas } from '../../lib/canvas/Canvas.tsx'
import { CanvasToolbar } from '../../lib/canvas/CanvasToolbar.tsx'
import {
  useCanvas,
  type CanvasState,
  type DragHandler,
  type DragSession,
  type GestureContext,
} from '../../lib/canvas/useCanvas.ts'
import { CanvasIcon } from './CanvasIcon.tsx'
import { relationship, type Draft, type EditLink } from './draft.ts'
import { Face } from './Face.tsx'
import { W, H, layout, bounds, sharedBranches, type Positions } from './layout.ts'
import { Pulse } from './Pulse.tsx'
import { useCardKeys } from './useCardKeys.ts'

type DrawType = 'directional' | 'association'
type Wire = Point & { id: string; target?: string; type: DrawType }
interface Props {
  draft: Draft
  focus: string[]
  move: (person: string, pt: Point) => void
  select: (person: string) => void
  wireEdit: (link: EditLink) => void
  draw: (link: Connection) => void
  arrange: () => void
  undo?: () => void
  redo?: () => void
  play: () => void
  live: boolean
  transient: boolean
  emptyAdd: () => void
  voice: () => void
  selected?: string
}
function nameOf(draft: Draft, id: string) {
  return draft.cards.find((p) => p.id === id)?.name ?? ''
}

/** Route links above a shared row so intermediate cards cannot cover the line or its label. */
function routeLink(source: Point, target: Point, hierarchy: boolean, narrow: boolean, separate = false) {
  const x1 = source.x + W / 2,
    y1 = source.y + H / 2
  const x2 = target.x + W / 2,
    y2 = target.y + H / 2
  const x = (x1 + x2) / 2,
    y = (y1 + y2) / 2
  if (!hierarchy && Math.abs(y1 - y2) < H) {
    const top = Math.min(source.y, target.y) - 30
    return { d: `M${x1} ${source.y} V${top + 14} Q${x1} ${top} ${x} ${top} T${x2} ${top + 14} V${target.y}`, x, y: top }
  }
  if (narrow && hierarchy && y1 > y2 + H + 40 && Math.abs(x1 - x2) < 22) {
    // A grandchild shares its column with the other children. Run its link beside them.
    const side = source.x < -W / 2 ? 1 : -1
    const edge = x1 + (side * W) / 2,
      rail = edge + side * 10,
      branch = target.y + H + 12
    return {
      d: `M${edge} ${y1} Q${rail} ${y1} ${rail} ${y1 - 10} V${branch + 10} q0 -10 ${-side * 10} -10 H${x2} V${target.y + H}`,
      x: x2,
      y: branch,
    }
  }
  if ((hierarchy && Math.abs(y1 - y2) > H + 8) || Math.abs(y1 - y2) > Math.abs(x1 - x2)) {
    const dy = Math.sign(y2 - y1)
    const dx = Math.sign(x2 - x1)
    const start = y1 + (dy * H) / 2,
      end = y2 - (dy * H) / 2
    if (separate) return { d: `M${x1} ${start} C${x1} ${y} ${x2} ${y} ${x2} ${end}`, x, y }
    const r = Math.min(16, Math.abs(x2 - x1) / 2, Math.abs(end - start) / 2)
    return {
      d: `M${x1} ${start} V${y - dy * r} Q${x1} ${y} ${x1 + dx * r} ${y} H${x2 - dx * r} Q${x2} ${y} ${x2} ${y + dy * r} V${end}`,
      x: hierarchy ? x1 : x,
      y,
    }
  }
  const side = Math.sign(x2 - x1) || 1
  return { d: `M${x1 + (side * W) / 2} ${y1} C${x} ${y1} ${x} ${y2} ${x2 - (side * W) / 2} ${y2}`, x, y }
}
function Links({
  draft,
  coords,
  branches,
  open,
  hover,
  canvas,
  focus,
  wire,
}: {
  draft: Draft
  coords: Positions
  branches: ReturnType<typeof sharedBranches>
  open: (link: Connection) => void
  hover?: string
  canvas: CanvasState
  focus: string[]
  wire: Wire | null
}) {
  return (
    <svg className="wires" overflow="visible" width="1" height="1">
      <defs>
        <marker
          id="sky-group-arrow"
          orient="auto"
          refX="9"
          refY="5"
          markerWidth="8"
          markerHeight="8"
          viewBox="0 0 10 10"
        >
          <path d="M0 0 L10 5 L0 10 Z" fill="var(--sky-workstream-violet-accent)" />
        </marker>
      </defs>
      {draft.connections.map((l) => {
        if (!coords[l.from] || !coords[l.to]) return null
        const key = JSON.stringify([l.from, l.to, l.type]),
          hierarchy = l.type === 'hierarchy'
        const {
          d: path,
          x,
          y,
        } = hierarchy
          ? routeLink(coords[l.to], coords[l.from], true, canvas.size.x < 650, branches.separate(l))
          : routeLink(coords[l.from], coords[l.to], false, canvas.size.x < 650)
        const d = branches.paths.get(l) ?? path
        const title = nameOf(draft, l.from) + ' · ' + (l.label || relationship[l.type]) + ' · ' + nameOf(draft, l.to)
        const label = l.label && l.label.length > 26 ? l.label.slice(0, 25) + '…' : l.label
        const width = Math.max(60, (label?.length ?? 0) * 7 + 24)
        const on = hover === l.from || hover === l.to || (focus.includes(l.from) && focus.includes(l.to))
        return (
          <g
            key={key}
            className={'wire ' + l.type + (on ? ' lit' : '')}
            onClick={() => {
              if (canvas.canClick()) open(l)
            }}
          >
            <path d={d} className="stroke" markerEnd={l.type === 'directional' ? 'url(#sky-group-arrow)' : undefined} />
            <path
              d={d}
              className="hit"
              tabIndex={0}
              role="button"
              aria-label={title}
              onKeyDown={(e) => {
                if (e.key === 'Enter') open(l)
              }}
            >
              <title>{title}</title>
            </path>
            {label && (
              <g className="wire-label" transform={`translate(${x} ${y})`}>
                <title>{title}</title>
                <rect x={-width / 2} y="-12" rx="12" width={width} height="24" />
                <text textAnchor="middle" y="4">
                  {label}
                </text>
              </g>
            )}
          </g>
        )
      })}
      {wire && coords[wire.id] && (!wire.target || coords[wire.target]) && (
        <path
          className={'wire-temp ' + wire.type}
          markerEnd={wire.type === 'directional' ? 'url(#sky-group-arrow)' : undefined}
          d={
            wire.target
              ? routeLink(coords[wire.id], coords[wire.target], false, false).d
              : 'M' + (coords[wire.id].x + W / 2) + ' ' + (coords[wire.id].y + H / 2) + 'L' + wire.x + ' ' + wire.y
          }
        />
      )}
    </svg>
  )
}
function SmallButton({
  name,
  doIt,
  icon,
  disabled = false,
  children,
}: {
  name: string
  doIt?: () => void
  icon: 'undo' | 'redo' | 'map'
  disabled?: boolean
  children?: ReactNode
}) {
  return (
    <button title={name} aria-label={name} className="small-btn" onClick={doIt} disabled={disabled}>
      <CanvasIcon n={icon} />
      {children}
    </button>
  )
}
export function GroupMap({
  draft,
  focus,
  move,
  select,
  wireEdit,
  draw,
  arrange,
  undo,
  redo,
  play,
  live,
  transient,
  emptyAdd,
  voice,
  selected,
}: Props) {
  const keys = useCardKeys(draft.cards, live)
  const [hover, setHover] = useState<string>()
  const [dragPos, showPos] = useState<(Point & { id: string }) | null>(null)
  const [wire, showWire] = useState<Wire | null>(null)
  const [drawing, setDrawing] = useState<DrawType>()
  const [snap, setSnap] = useState(true)
  const [narrow, setNarrow] = useState(innerWidth < 650)
  const { positions: pos, colors } = useMemo(() => layout(draft, narrow), [draft, narrow])
  const coords = dragPos ? { ...pos, [dragPos.id]: dragPos } : pos
  const branches = sharedBranches(draft.connections, coords)

  const range = () => {
    const box = bounds(coords)
    if (!box) return null
    const topLink = draft.connections.some(
      ({ from, to, type }) =>
        type !== 'hierarchy' &&
        Math.abs(coords[from].y - coords[to].y) < H &&
        Math.min(coords[from].y, coords[to].y) < box.y + 44,
    )
    return topLink ? { ...box, y: box.y - 44, height: box.height + 44 } : box
  }
  function beginWire(id: string, c: GestureContext, type: DrawType): DragSession {
    const locate = (pt: Point, shift: boolean): Wire => {
      const p = worldAt(c.current(), pt)
      const target = Object.keys(pos).find(
        (k) =>
          k !== id && p.x >= pos[k].x - 8 && p.x <= pos[k].x + W + 8 && p.y >= pos[k].y - 8 && p.y <= pos[k].y + H + 8,
      )
      return { ...p, id, target, type: shift ? 'association' : type }
    }
    let last: Point | undefined
    let shift = false
    function stop() {
      showWire(null)
      setDrawing(undefined)
    }
    return {
      immediate: true,
      move(pt, _, e) {
        last = pt
        shift = e.shiftKey
        showWire(locate(pt, shift))
      },
      refresh(modifiers) {
        shift = modifiers?.shiftKey ?? shift
        if (last) showWire(locate(last, shift))
      },
      end(pt, _, moved, e) {
        stop()
        const end = locate(pt, e.shiftKey)
        if (end.target) draw({ from: id, to: end.target, type: end.type })
        else if (!moved) wireEdit({ from: id, to: '', type: end.type })
      },
      cancel: stop,
    }
  }

  const drag: DragHandler = {
    start(e, c) {
      const el = (e.target as Element).closest<HTMLElement>('[data-person]')
      if (c.wantsPan) return 'pan'
      if (!el) return (e.target as Element).closest<HTMLElement>('g.wire') ? 'none' : 'pan'
      const id = el.dataset.person!
      if (transient) return 'none'
      if (drawing) return beginWire(id, c, drawing)
      const origin = pos[id]
      const offset = { x: c.world.x - origin.x, y: c.world.y - origin.y }
      function at(pt: Point, evt: PointerEvent) {
        const p = worldAt(c.current(), pt)
        let x = p.x - offset.x,
          y = p.y - offset.y
        if (snap && !evt.altKey) {
          for (const [key, q] of Object.entries(pos))
            if (key !== id) {
              if (Math.abs(q.x - x) < 8) x = q.x
              if (Math.abs(q.y - y) < 8) y = q.y
            }
        }
        return { id, x: Math.round(x), y: Math.round(y) }
      }
      return {
        move(pt, _, e) {
          showPos(at(pt, e))
        },
        end(pt, _, m, e) {
          showPos(null)
          if (m) {
            const { x, y } = at(pt, e)
            move(id, { x, y })
          }
        },
        cancel() {
          showPos(null)
        },
      }
    },
    control(e, c) {
      const port = (e.target as Element).closest<HTMLElement>('[data-port]')
      if (!port || transient) return 'none'
      return beginWire(port.dataset.port!, c, drawing ?? 'directional')
    },
  }
  const canvas = useCanvas({
    drag,
    bounds: (selection) =>
      selection && selected && coords[selected] ? { ...coords[selected], width: W, height: H } : range(),
  })
  const { size, publish } = canvas
  useEffect(() => {
    if (!drawing) return
    if (transient || canvas.tool === 'hand') {
      setDrawing(undefined)
      return
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape' || e.key.toLowerCase() === 'v') setDrawing(undefined)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [drawing, transient, canvas.tool])
  useLayoutEffect(() => {
    setNarrow(size.x < 650)
  }, [size.x])
  function fit() {
    const b = range()
    if (!b) return
    const compact = size.x < 650,
      top = compact ? 54 : 72,
      foot = compact ? 126 : 145,
      vh = Math.max(90, size.y - top - foot)
    const z = Math.max(0.15, Math.min(1, (size.x - (compact ? 22 : 70)) / b.width, vh / b.height))
    publish({ zoom: z, x: size.x / 2 - z * (b.x + b.width / 2), y: top + vh / 2 - z * (b.y + b.height / 2) })
  }

  // Dragging a card must not move the camera. Refit only on structural changes or resetting manual positions.
  const signature = JSON.stringify([draft.cards.map((p) => p.id), draft.connections.map((c) => [c.from, c.to, c.type])])
  const adjusted = draft.positions.length > 0
  useLayoutEffect(() => {
    if (size.x && size.y) fit()
  }, [size.x, size.y, signature, narrow])
  useLayoutEffect(() => {
    if (!adjusted && size.x && size.y) fit()
  }, [adjusted])
  const overlay = (
    <>
      <div className="canvas-extra" data-canvas-control>
        {draft.cards.length > 1 && !transient && (
          <div className="action-shell draw-tools" role="group" aria-label="Draw connections">
            {(['association', 'directional'] as const).map((type) => (
              <button
                key={type}
                className="small-btn"
                aria-pressed={drawing === type}
                aria-label={'Draw ' + relationship[type].toLowerCase()}
                title={'Draw ' + relationship[type].toLowerCase() + ' between cards'}
                onClick={() => {
                  canvas.setTool('select')
                  setDrawing(drawing === type ? undefined : type)
                }}
              >
                <CanvasIcon n={type === 'association' ? 'segment' : 'diagonal'} s={18} />
              </button>
            ))}
          </div>
        )}
        <div className="action-shell">
          <SmallButton name="Undo (⌘ Z)" disabled={!undo || transient} icon="undo" doIt={undo} />
          <SmallButton name="Redo (⌘ Shift Z)" disabled={!redo || transient} icon="redo" doIt={redo} />
        </div>
        <div className="action-shell">
          <SmallButton
            name="Auto-arrange"
            disabled={!draft.cards.length || transient}
            icon="map"
            doIt={() => {
              arrange()
              if (!adjusted) fit()
            }}
          >
            <span>Arrange</span>
          </SmallButton>
        </div>
      </div>
      <CanvasToolbar
        canvas={{
          ...canvas,
          fit,
          setTool: (tool) => {
            setDrawing(undefined)
            canvas.setTool(tool)
          },
        }}
        snapping={snap}
        onSnappingChange={setSnap}
      />
      {!draft.cards.length && (
        <div className="starting" data-canvas-control>
          <div className="intro-graphic">
            <div />
            <Pulse active={live} />
            <div />
          </div>
          <h2>{live ? 'Who’s in this group?' : 'Who belongs together?'}</h2>
          <p>
            {live
              ? 'Say a few names and watch them appear.'
              : 'Tell Sky who to add, then describe how they’re connected.'}
          </p>
          {!live && (
            <>
              <button className="quote" onClick={play}>
                <CanvasIcon n="play" s={14} /> “Create the Atlas Leadership group. Add Maya, Theo and Priya.”
              </button>
              <div className="intro-actions">
                <button onClick={voice}>
                  <CanvasIcon n="wave" s={17} /> Start voice
                </button>
                <button onClick={emptyAdd}>
                  <CanvasIcon n="people" s={17} /> Choose people
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {(wire || drawing) && (
        <div className="drawtip" role="status">
          {wire?.target ? 'Release to connect with ' + nameOf(draft, wire.target) : 'Drag from one card to another'}
        </div>
      )}
    </>
  )
  return (
    <Canvas
      canvas={canvas}
      className={'group-map' + (dragPos ? ' dragging' : '') + (wire || drawing ? ' drawing' : '')}
      overlay={overlay}
      aria-label="Group canvas"
    >
      <Links
        draft={draft}
        coords={coords}
        branches={branches}
        open={(l) => !transient && wireEdit({ ...l, original: l })}
        hover={hover || selected}
        canvas={canvas}
        focus={focus}
        wire={wire}
      />
      {draft.cards.map((p) => {
        const c = coords[p.id]
        const linked = p.reference && /^(projects|groups)\/(.+)$/.exec(p.name)
        const caption =
          live && p.create ? 'Checking name…' : linked ? (linked[1] === 'projects' ? 'Project' : 'Group') : p.role
        const active = focus.includes(p.id) || wire?.target === p.id || selected === p.id
        return (
          <div
            key={keys.get(p.id)}
            data-provisional={(live && p.create) || undefined}
            data-person={p.id}
            className={'person-card' + (active ? ' highlighted' : '') + (dragPos?.id === p.id ? ' moving' : '')}
            style={
              {
                left: c.x,
                top: c.y,
                width: W,
                height: H,
                '--fill': 'var(--sky-workstream-' + colors[p.id] + '-fill)',
                '--stroke': 'var(--sky-workstream-' + colors[p.id] + '-border)',
                '--ink': 'var(--sky-workstream-' + colors[p.id] + '-ink)',
              } as CSSProperties
            }
            onMouseEnter={() => setHover(p.id)}
            onMouseLeave={() => setHover(undefined)}
          >
            <button
              className="person-body"
              title={[p.name, p.role].filter(Boolean).join(' · ')}
              onClick={() => {
                if (canvas.canClick() && !transient) select(p.id)
              }}
              aria-label={'View ' + p.name}
            >
              <Face p={p} />
              <span className="person-copy">
                <strong>{linked ? linked[2] : p.name}</strong>
                {caption && <span>{caption}</span>}
              </span>
            </button>
            {draft.connections.some(
              (k) =>
                k.type === 'hierarchy' &&
                k.to === p.id &&
                (!narrow || Math.abs(coords[k.from].x - coords[k.to].x) > 22),
            ) && <span className="plug top" />}
            {draft.connections.some((k) => k.type === 'hierarchy' && k.from === p.id && !branches.paths.has(k)) && (
              <span className="plug bottom" />
            )}
            {!transient && draft.cards.length > 1 && (
              <button
                className="port"
                aria-label={'Connect ' + p.name}
                title="Drag to draw an arrow · Shift for a line"
                data-canvas-control
                data-port={p.id}
                onClick={(e) => {
                  if (!transient && e.detail === 0) wireEdit({ from: p.id, to: '', type: drawing ?? 'directional' })
                }}
              >
                <CanvasIcon n={drawing === 'association' ? 'segment' : 'arrow'} s={15} />
              </button>
            )}
          </div>
        )
      })}
    </Canvas>
  )
}
