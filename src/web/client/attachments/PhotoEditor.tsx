import './PhotoEditor.css'
import { Button } from '@mantine/core'
import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from 'react'
import {
  changesPicture,
  cropPixels,
  isWholePicture,
  type PhotoEdit,
  type QuarterTurns,
  quarterTurns,
  turnedSize,
  turnRect,
  type UnitRect,
  WHOLE_PICTURE,
} from '#universal/photos/edit.ts'
import { CROP_HANDLES, type CropHandle, dragCrop } from './cropBox.ts'

const HANDLE_NAMES: Record<Exclude<CropHandle, 'move'>, string> = {
  nw: 'Top-left corner',
  n: 'Top edge',
  ne: 'Top-right corner',
  e: 'Right edge',
  se: 'Bottom-right corner',
  s: 'Bottom edge',
  sw: 'Bottom-left corner',
  w: 'Left edge',
}

/** A crop never gets smaller than this on screen, so its handles stay apart. */
const MIN_CROP_PX = 40

/** A small picture is shown larger than life up to this, so there is something to grab. */
const MIN_FRAME_PX = 280

/** How far one press of an arrow key moves a handle, and with Shift held. */
const NUDGE = 0.01
const BIG_NUDGE = 0.05

/**
 * Crop and rotate one photo, in place of the viewer's stage. Everything done here is one edit:
 * nothing reaches the file until Save, and Cancel leaves the photo exactly as it was.
 *
 * The crop box lives in fractions of the picture as it is currently turned, which is what the
 * service expects, so the screen size of the photo never enters the saved edit.
 *
 * LATER: change part of a photo by describing it (AI editing, not built).
 * The person selects part of the photo, types what should change there, such as "remove the power
 * line from the sky", and Sky shows the result beside the photo to keep or discard.
 *   - Selecting: a second tool beside the crop box. `dragCrop` already gives a rectangle, and
 *     chat's `ImageMarkupEditor` already draws circles, arrows and freehand marks with a note for
 *     each. Reuse one of them; do not add a third way to point at part of a picture.
 *   - Asking: a text box in the bar below, about the selection. Nothing is sent until the person
 *     presses a button that says what it will do.
 *   - Making the picture: the service calls `sky ai:image` with the photo as its reference and the
 *     selection as its markup overlay, or as a mask when the area must be exact. That command
 *     already owns models, sizes and review. It needs its own entry in Settings → AI → Models →
 *     By Task, and it runs long enough to be a job with progress, not one waiting request.
 *   - Size: image models return about 8 megapixels and a phone photo is 24. Either only the
 *     selected area is replaced inside the full-size photo, or the person is told the result is
 *     smaller before keeping it.
 *   - Keeping the result: the same door as a crop, `POST /docs/_api/media/edit/*`. The result
 *     takes the photo's place, the capture date and place are copied from the photo it replaces
 *     (a generated file has none), faces are checked again, and the result joins the photo's
 *     versions like any other edit (`#lib/photos/history.ts`), with what was asked kept beside it.
 *   - A generated change is never saved before the person has seen it.
 */
export function PhotoEditor({
  src,
  alt,
  saving,
  problem,
  onCancel,
  onSave,
}: {
  /** The photo as the browser can show it: the file itself, camera orientation applied */
  src: string
  alt: string
  saving: boolean
  /** Why the last Save did not go through, in words for the person */
  problem: string
  onCancel: () => void
  onSave: (edit: PhotoEdit) => void
}) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [failed, setFailed] = useState(false)
  const [turns, setTurns] = useState<QuarterTurns>(0)
  const [crop, setCrop] = useState<UnitRect>(WHOLE_PICTURE)
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ handle: CropHandle; x: number; y: number; start: UnitRect; w: number; h: number } | null>(null)

  // The room the stage offers, kept current as the dialog or the window changes size.
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = () => {
      const style = getComputedStyle(stage)
      const w = stage.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
      const h = stage.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom)
      setRoom((cur) => (cur && cur.w === w && cur.h === h ? cur : { w: Math.max(1, w), h: Math.max(1, h) }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  const turned = natural ? turnedSize(natural.w, natural.h, turns) : null
  // As large as the room allows without enlarging the photo, except that a tiny one is enlarged enough to work on.
  const scale =
    turned && room
      ? Math.min(
          room.w / turned.width,
          room.h / turned.height,
          Math.max(1, MIN_FRAME_PX / Math.max(turned.width, turned.height)),
        )
      : 0
  const frame = turned && scale > 0 ? { w: turned.width * scale, h: turned.height * scale } : null
  const sideways = turns % 2 === 1

  const edit: PhotoEdit = { turns, ...(isWholePicture(crop) ? {} : { crop }) }
  const changed = changesPicture(edit)
  const result = turned ? cropPixels(edit.crop, turned.width, turned.height) : null
  const minCrop = frame
    ? { w: Math.min(1, MIN_CROP_PX / frame.w), h: Math.min(1, MIN_CROP_PX / frame.h) }
    : { w: 0.1, h: 0.1 }

  const turn = (direction: 1 | -1) => {
    // The crop stays on the same part of the picture as the picture turns under it.
    setCrop((cur) => turnRect(cur, direction === 1 ? 1 : 3))
    setTurns((cur) => quarterTurns(cur + direction))
  }

  const reset = () => {
    setTurns(0)
    setCrop(WHOLE_PICTURE)
  }

  const startDrag = (handle: CropHandle) => (event: PointerEvent<HTMLElement>) => {
    if (saving || !event.isPrimary || event.button !== 0) return
    const bounds = frameRef.current?.getBoundingClientRect()
    if (!bounds || bounds.width === 0 || bounds.height === 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.focus()
    drag.current = { handle, x: event.clientX, y: event.clientY, start: crop, w: bounds.width, h: bounds.height }
    setDragging(true)
  }

  const moveDrag = (event: PointerEvent<HTMLElement>) => {
    const active = drag.current
    if (!active) return
    const dx = (event.clientX - active.x) / active.w
    const dy = (event.clientY - active.y) / active.h
    setCrop(dragCrop(active.start, active.handle, dx, dy, minCrop))
  }

  const endDrag = () => {
    if (!drag.current) return
    drag.current = null
    setDragging(false)
  }

  const nudge = (handle: CropHandle) => (event: KeyboardEvent<HTMLElement>) => {
    const step = event.shiftKey ? BIG_NUDGE : NUDGE
    const by: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }
    const move = by[event.key]
    if (!move || saving) return
    event.preventDefault()
    event.stopPropagation()
    setCrop((cur) => dragCrop(cur, handle, move[0], move[1], minCrop))
  }

  return (
    <div className="sky-pe">
      <div className="sky-pe-stage" ref={stageRef}>
        {failed ? (
          <p className="sky-pe-failed" role="alert">
            This photo could not be opened for editing. Cancel to go back to it.
          </p>
        ) : (
          <div
            className="sky-pe-frame"
            ref={frameRef}
            data-ready={frame ? 'true' : 'false'}
            style={frame ? { width: frame.w, height: frame.h } : undefined}
          >
            <img
              className="sky-pe-img"
              src={src}
              alt={alt}
              draggable={false}
              style={
                frame
                  ? {
                      width: sideways ? frame.h : frame.w,
                      height: sideways ? frame.w : frame.h,
                      transform: `translate(-50%, -50%) rotate(${turns * 90}deg)`,
                    }
                  : undefined
              }
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget
                if (naturalWidth > 0 && naturalHeight > 0) setNatural({ w: naturalWidth, h: naturalHeight })
                else setFailed(true)
              }}
              onError={() => setFailed(true)}
            />
            {frame ? (
              <>
                <div className="sky-pe-veil" aria-hidden="true">
                  <div
                    className="sky-pe-veil-hole"
                    style={{
                      left: `${crop.x * 100}%`,
                      top: `${crop.y * 100}%`,
                      width: `${crop.w * 100}%`,
                      height: `${crop.h * 100}%`,
                    }}
                  />
                </div>
                <div
                  className="sky-pe-crop"
                  role="group"
                  aria-label="Crop area. Arrow keys move it."
                  tabIndex={0}
                  data-dragging={dragging ? 'true' : undefined}
                  style={{
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.w * 100}%`,
                    height: `${crop.h * 100}%`,
                  }}
                  onPointerDown={startDrag('move')}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onLostPointerCapture={endDrag}
                  onKeyDown={nudge('move')}
                >
                  {CROP_HANDLES.map((handle) => (
                    <button
                      key={handle}
                      type="button"
                      className="sky-pe-handle"
                      data-handle={handle}
                      aria-label={`${HANDLE_NAMES[handle]}. Arrow keys move it.`}
                      onPointerDown={startDrag(handle)}
                      onKeyDown={nudge(handle)}
                    />
                  ))}
                </div>
              </>
            ) : null}
          </div>
        )}
      </div>

      <div className="sky-pe-bar">
        <div className="sky-pe-tools">
          <Button size="sm" disabled={saving || !frame} onClick={() => turn(-1)}>
            ↺ Rotate left
          </Button>
          <Button size="sm" disabled={saving || !frame} onClick={() => turn(1)}>
            ↻ Rotate right
          </Button>
        </div>
        {problem ? (
          <p className="sky-pe-readout" data-tone="problem" role="alert">
            {problem}
          </p>
        ) : (
          <p className="sky-pe-readout" role="status">
            {changed && result ? `${result.width} × ${result.height}` : frame ? 'Drag a corner to crop.' : ''}
          </p>
        )}
        <div className="sky-pe-actions">
          {changed ? (
            <Button size="sm" disabled={saving} onClick={reset}>
              Reset
            </Button>
          ) : null}
          <Button size="sm" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" loading={saving} disabled={!changed} onClick={() => onSave(edit)}>
            Save
          </Button>
        </div>
      </div>
    </div>
  )
}
