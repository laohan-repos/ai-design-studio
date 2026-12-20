import type { Artwork } from '../types'
import type { ThumbnailEdge } from './artwork-url'

export type Point = { x: number; y: number }
export type Viewport = Point & { zoom: number }
export type DragGroup = { anchor: string; origins: ReadonlyMap<string, Point> }
type Rect = { left: number; top: number; right: number; bottom: number }
type CardSize = { width: number } & ({ kind?: 'artwork' } | { kind: 'design'; height: number })
type Card = Pick<Artwork, 'id' | 'x' | 'y'> & CardSize

export type CanvasWindow = {
  bounds: Rect
  movingBounds?: Rect
  group?: DragGroup
  edge: ThumbnailEdge
}

export const designCaptionHeight = 48
export const nodeHeight = (item: CardSize, compact = false) => item.kind === 'design'
  ? item.height + (compact ? 0 : designCaptionHeight)
  : item.width + (compact ? 0 : 72)

// Different thresholds going in and out prevent repeated image requests when
// a trackpad gesture oscillates near the boundary between two levels of detail.
export function thumbnailEdge(zoom: number, previous?: ThumbnailEdge): ThumbnailEdge {
  if (zoom < (previous === 96 ? .265 : .22)) return 96
  if (zoom >= (previous === 0 ? 2.25 : 2.6)) return 0
  if (zoom >= (previous === 768 ? 1.05 : 1.2)) return 768
  return 384
}

export function zoomAt(view: Viewport, factor: number, px: number, py: number): Viewport {
  const zoom = Math.max(.05, Math.min(4, view.zoom * factor))
  const scale = zoom / view.zoom
  return { x: px - (px - view.x) * scale, y: py - (py - view.y) * scale, zoom }
}

// Keep a small guard for card shadows. Only replace the mounted range once the
// viewport has consumed its extra screen-space margin, including while zooming.
function padded(rect: Rect, padding: number): Rect {
  return { left: rect.left - padding, top: rect.top - padding, right: rect.right + padding, bottom: rect.bottom + padding }
}

function contains(outer: Rect, inner: Rect) {
  return outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom
}

export function canvasWindow(previous: CanvasWindow | undefined, view: Viewport, size: { width: number; height: number },
  drag?: Point & { group: DragGroup }): CanvasWindow {
  const { x, y, zoom } = view
  const screen = padded({ left: -x / zoom, top: -y / zoom, right: (size.width - x) / zoom, bottom: (size.height - y) / zoom }, 72)
  // Query moving cards in their original coordinates. A selected card that was
  // off screen at pointer-down may scroll into view as the whole group moves.
  const moving = drag && {
    left: screen.left - drag.x, top: screen.top - drag.y, right: screen.right - drag.x, bottom: screen.bottom - drag.y
  }
  const edge = thumbnailEdge(zoom, previous?.edge)
  if (previous && previous.edge === edge && previous.group === drag?.group &&
      contains(previous.bounds, screen) && (!moving || (previous.movingBounds && contains(previous.movingBounds, moving)))) {
    // Shrink the mounted range again after zooming in.
    if ((previous.bounds.right - previous.bounds.left) <= (size.width + 1024) / zoom + 144) return previous
  }
  const margin = 224 / zoom
  return { bounds: padded(screen, margin), movingBounds: moving && padded(moving, margin), group: drag?.group, edge }
}

export function visibleCard(item: Card, range: CanvasWindow) {
  if (range.group?.anchor === item.id) return true // Keep the pointer capture target mounted.
  const origin = range.group?.origins.get(item.id)
  const { x, y } = origin ?? item
  const bounds = origin && range.movingBounds ? range.movingBounds : range.bounds
  return x < bounds.right && x + item.width > bounds.left && y < bounds.bottom && y + nodeHeight(item, range.edge === 96) > bounds.top
}

export function moveGroup(group: DragGroup, dx: number, dy: number) {
  return Array.from(group.origins, ([id, origin]) => ({ id, x: origin.x + dx, y: origin.y + dy }))
}
