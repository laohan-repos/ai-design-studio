import { useCallback, useEffect, useLayoutEffect, useRef, type PointerEvent } from 'react'
import type { PosterLayerMaskPreview, PosterMaskStroke, PosterPoint } from '@/lib/poster'
import { posterMaskStrokePointLimit } from '@/lib/poster-limits'
import { resampleStroke } from '@/lib/stroke-points'

type Props = {
  preview: PosterLayerMaskPreview & { sourceImage: HTMLImageElement; maskImage: HTMLImageElement }
  mode: PosterMaskStroke['mode']
  radius: number
  disabled: boolean
  showOverlay: boolean
  onDrawingChange(drawing: boolean): void
  onStroke(stroke: PosterMaskStroke): void
}
type Gesture = {
  pointerId: number
  preview: PosterLayerMaskPreview
  stroke: PosterMaskStroke
}
function paintStroke(context: CanvasRenderingContext2D, stroke: PosterMaskStroke, width: number, height: number) {
  const radius = stroke.radius * Math.min(width, height)
  const [first, ...rest] = stroke.points
  context.save()
  context.globalCompositeOperation = stroke.mode === 'hide' ? 'destination-out' : 'source-over'
  context.beginPath()
  if (rest.length) {
    context.lineWidth = radius * 2
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.strokeStyle = '#fff'
    context.moveTo(first.x * width, first.y * height)
    for (const point of rest) context.lineTo(point.x * width, point.y * height)
    context.stroke()
  } else {
    context.fillStyle = '#fff'
    context.arc(first.x * width, first.y * height, radius, 0, Math.PI * 2)
    context.fill()
  }
  context.restore()
}

export function PosterMaskCanvas({ preview, mode, radius, disabled, showOverlay, onDrawingChange, onStroke }: Props) {
  const frame = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const maskCanvas = useRef<HTMLCanvasElement>()
  const working = useRef<HTMLCanvasElement>()
  const cursor = useRef<SVGCircleElement>(null)
  const gesture = useRef<Gesture>()
  const paint = useRef<() => void>(() => {})
  const nextFrame = useRef<number>()
  const { width, height } = preview
  const ratio = width / height

  const schedulePaint = useCallback(() => {
    if (nextFrame.current !== undefined) return
    nextFrame.current = requestAnimationFrame(() => {
      nextFrame.current = undefined
      paint.current()
    })
  }, [])

  const clearGesture = useCallback(() => {
    const pointerId = gesture.current?.pointerId
    gesture.current = undefined
    onDrawingChange(false)
    if (pointerId !== undefined && frame.current?.hasPointerCapture(pointerId)) frame.current.releasePointerCapture(pointerId)
    schedulePaint()
  }, [onDrawingChange, schedulePaint])

  useLayoutEffect(() => {
    const active = gesture.current
    if (!active) return
    if (disabled || active.preview !== preview) clearGesture()
  }, [clearGesture, disabled, preview])

  useLayoutEffect(() => {
    const base = working.current ??= document.createElement('canvas')
    base.width = width
    base.height = height
    base.getContext('2d')?.drawImage(preview.maskImage, 0, 0, width, height)
  }, [height, preview, width])

  useLayoutEffect(() => {
    paint.current = () => {
      if (!working.current) return
      const context = canvas.current?.getContext('2d')
      if (!context) return
      const mask = maskCanvas.current ??= document.createElement('canvas')
      if (mask.width !== width) mask.width = width
      if (mask.height !== height) mask.height = height
      const alpha = mask.getContext('2d')
      if (!alpha) return
      alpha.clearRect(0, 0, width, height)
      alpha.drawImage(working.current, 0, 0)
      const active = gesture.current
      if (active?.preview === preview) paintStroke(alpha, active.stroke, width, height)

      context.clearRect(0, 0, width, height)
      context.save()
      if (showOverlay) {
        context.fillStyle = 'rgba(239, 68, 68, 0.48)'
        context.fillRect(0, 0, width, height)
        context.globalCompositeOperation = 'destination-out'
        context.drawImage(mask, 0, 0)
        context.globalCompositeOperation = 'destination-atop'
        context.drawImage(preview.sourceImage, 0, 0, width, height)
      } else {
        context.drawImage(preview.sourceImage, 0, 0, width, height)
        context.globalCompositeOperation = 'destination-in'
        context.drawImage(mask, 0, 0)
      }
      context.restore()
    }
    paint.current()
  }, [height, preview, showOverlay, width])

  useEffect(() => () => {
    if (nextFrame.current !== undefined) cancelAnimationFrame(nextFrame.current)
    nextFrame.current = undefined
    if (gesture.current) onDrawingChange(false)
    gesture.current = undefined
  }, [onDrawingChange])

  function pointsAt(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    const relative = (value: number, offset: number, size: number) => Math.min(1, Math.max(0, (value - offset) / size))
    const point = (sample: { clientX: number; clientY: number }): PosterPoint => ({
      x: relative(sample.clientX, bounds.left, bounds.width),
      y: relative(sample.clientY, bounds.top, bounds.height)
    })
    const samples = event.nativeEvent.getCoalescedEvents?.() ?? []
    return [...samples.map(point), point(event)]
  }

  function placeCursor(point?: PosterPoint, activeRadius = radius) {
    if (!cursor.current) return
    cursor.current.style.visibility = point ? 'visible' : 'hidden'
    if (!point) return
    cursor.current.setAttribute('cx', String(point.x * width))
    cursor.current.setAttribute('cy', String(point.y * height))
    cursor.current.setAttribute('r', String(activeRadius * Math.min(width, height)))
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (disabled || gesture.current || event.button !== 0) return
    const point = pointsAt(event).at(-1)!
    placeCursor(point)
    gesture.current = { pointerId: event.pointerId, preview, stroke: { mode, radius, points: [point] } }
    onDrawingChange(true)
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    schedulePaint()
  }

  function update(event: PointerEvent<HTMLDivElement>, finish = false) {
    const active = gesture.current
    if (disabled || (active && active.pointerId !== event.pointerId)) return
    const samples = pointsAt(event)
    placeCursor(samples.at(-1), active?.stroke.radius)
    if (!active) return
    const minimumStep = Math.min(1.5, Math.max(0.25, active.stroke.radius * Math.min(width, height) * 0.04))
    for (const [index, point] of samples.entries()) {
      const previous = active.stroke.points.at(-1)!
      const threshold = finish && index === samples.length - 1 ? 0.01 : minimumStep
      if (Math.hypot((point.x - previous.x) * width, (point.y - previous.y) * height) >= threshold) active.stroke.points.push(point)
    }
    if (active.stroke.points.length > posterMaskStrokePointLimit * 4) {
      active.stroke.points = resampleStroke(active.stroke.points, posterMaskStrokePointLimit * 2, width, height)
    }
    schedulePaint()
    if (!finish) return

    active.stroke.points = resampleStroke(active.stroke.points, posterMaskStrokePointLimit, width, height)
    const context = working.current?.getContext('2d')
    if (context) paintStroke(context, active.stroke, width, height)
    gesture.current = undefined
    onDrawingChange(false)
    placeCursor()
    onStroke(active.stroke)
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.pointerId !== event.pointerId) return
    placeCursor()
    clearGesture()
  }

  return <div className="flex h-full w-full items-center justify-center [container-type:size]">
    <div ref={frame} aria-label="图层蒙版画布" role="group" tabIndex={0}
      className={`checkerboard relative touch-none select-none overflow-hidden rounded-sm shadow-lg focus-visible:outline focus-visible:outline-blue-500 ${!disabled ? 'cursor-none' : ''}`}
      style={{ width: `min(100cqw, ${ratio * 100}cqh)`, aspectRatio: ratio }}
      onPointerDown={start} onPointerMove={event => update(event)} onPointerUp={event => update(event, true)}
      onPointerLeave={() => placeCursor()} onPointerCancel={cancel} onLostPointerCapture={cancel}
      onKeyDown={event => {
        if (event.key !== 'Escape' || gesture.current?.pointerId === undefined) return
        event.preventDefault()
        event.stopPropagation()
        placeCursor()
        clearGesture()
      }}>
      <canvas ref={canvas} width={width} height={height} aria-label="蒙版效果预览"
        className="pointer-events-none absolute inset-0 block size-full" />
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} className="pointer-events-none absolute inset-0 size-full">
        <circle ref={cursor} fill="none" stroke="white" vectorEffect="non-scaling-stroke"
          className={!disabled ? undefined : 'hidden'} style={{ visibility: 'hidden', filter: 'drop-shadow(0 0 1px #111827)' }} />
      </svg>
    </div>
  </div>
}
