import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { artworkThumbnail, type ThumbnailEdge } from '@/lib/artwork-url'
import { canvasWindow, designCaptionHeight, moveGroup, nodeHeight, visibleCard, zoomAt, type CanvasWindow, type DragGroup, type Point, type Viewport } from '@/lib/canvas-viewport'
import photos from '@/assets/canvas-photos.svg'
import { ArrowDownToLine, Copy, Focus, Hand, Keyboard, Layers3, LoaderCircle, Minus, MousePointer2, Pencil, Plus, Scan, Sparkles, TextCursorInput, Trash2 } from 'lucide-react'
import { Button } from './ui/button'
import { DesignThumbnail } from './DesignThumbnail'
import type { Artwork } from '@/types'
import type { ArtworkGroup } from '@/lib/canvas-groups'
import type { DesignSummary } from '@/lib/design'

export type CanvasImage = Artwork & { kind?: 'artwork' }
export type CanvasDesign = DesignSummary & { id: string; kind: 'design' }
export type CanvasItem = CanvasImage | CanvasDesign
type Tool = 'select' | 'hand'
type Interaction =
  | { type: 'pan'; sx: number; sy: number; x: number; y: number }
  | { type: 'marquee'; sx: number; sy: number; cx: number; cy: number }
  | { type: 'nodes'; sx: number; sy: number; group: DragGroup; x: number; y: number }
  | { type: 'pinch'; distance: number; zoom: number; focusX: number; focusY: number }

type Props = {
  active?: boolean
  items: CanvasItem[]
  groups: ArtworkGroup[]
  selectedIds: string[]
  focusArtworks?: { ids: string[]; fit?: boolean }
  onSelect(ids: string[]): void
  onMoveEnd(updates: Array<{ id: string; x: number; y: number }>): void
  onEdit(item: CanvasItem): void
  onDelete(item: CanvasItem): void
  onDuplicateDesign(item: CanvasDesign): void
  onRenameDesign(item: CanvasDesign): void
  showGrid: boolean
  previewsPaused?: boolean
  importing: boolean
  onImport(files: File[], point: Point): void
  onUpload(): void
  onGenerate(): void
  onHelp(): void
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const initialView: Viewport = { x: 120, y: 90, zoom: 1 }
type Scene = {
  view: Viewport
  range?: CanvasWindow
  drag?: Point
  marquee?: { left: number; top: number; width: number; height: number }
}

const CanvasCard = memo(function CanvasCard({ item, selected, group, edge, origin, previewsPaused }: {
  item: CanvasItem; selected: boolean; group?: string; edge: ThumbnailEdge; origin?: Point; previewsPaused?: boolean
}) {
  const compact = edge === 96
  const position = origin ?? item
  const ring = selected ? 'ring-2 ring-[#007aff]' : 'ring-1 ring-black/5 hover:ring-black/10'
  const detail = compact ? '' : selected ? 'shadow-[0_6px_16px_rgba(0,109,222,.17)]' : 'shadow-[0_3px_12px_rgba(34,39,50,.10)]'
  const design = item.kind === 'design'
  const caption = design ? item.name : item.prompt
  return <article data-artwork={design ? undefined : item.id} data-design={design ? item.id : undefined}
    data-revision={design ? item.revision : undefined} aria-label={design ? '设计稿「' + item.name + '」' : compact ? item.prompt : undefined}
    className={`absolute select-none overflow-hidden rounded-xl bg-white ${ring} ${detail}`}
    style={{ left: position.x, top: position.y, width: item.width, transform: origin ? 'var(--drag-offset)' : undefined }}>
    {design
      ? <DesignThumbnail designId={item.designId} revision={item.revision} paused={previewsPaused} compact={compact}
          className="checkerboard grid w-full grid-cols-1 grid-rows-1 place-items-center text-muted-foreground" style={{ height: item.height }} />
      : <img src={artworkThumbnail(item.src, edge)} draggable={false} decoding="async" className="block aspect-square w-full bg-[#f2f3f5] object-contain" />}
    {!compact && <div className={`flex gap-2 border-t border-slate-100 bg-white px-3 ${design ? 'items-center' : 'items-start py-2.5'}`}
      style={design ? { height: designCaptionHeight } : undefined}>
      {design && <span title="设计稿" className="grid size-6 shrink-0 place-items-center rounded-lg bg-[#eaf3ff] text-[#006bd6]">
        <Layers3 className="size-4" />
      </span>}
      <p title={caption} className={`min-w-0 flex-1 leading-5 ${design ? 'truncate text-sm font-semibold' : 'line-clamp-2 text-[13px] font-medium text-[#44444b]'}`}>{caption}</p>
      {group && <span className="max-w-[40%] truncate rounded bg-blue-50 px-1.5 text-[10px] leading-5 text-blue-700" title={group}>{group}</span>}
    </div>}
  </article>
})

// The camera and drag transform live above this memo boundary. Crossing the
// overscan margin updates the children without recreating unaffected cards.
const CanvasList = memo(function CanvasList({ items, range, selected, groups, previewsPaused }: {
  items: CanvasItem[]; range: CanvasWindow; selected: Set<string>; groups: ArtworkGroup[]; previewsPaused?: boolean
}) {
  const names = useMemo(() => new Map(groups.map(group => [group.id, group.name])), [groups])
  const visible = useMemo(() => items.filter(item => visibleCard(item, range)), [items, range])
  return <>{visible.map(item => <CanvasCard key={item.id} item={item} edge={range.edge} previewsPaused={previewsPaused}
    selected={selected.has(item.id)} group={item.groupId ? names.get(item.groupId) : undefined}
    origin={range.group?.origins.get(item.id)} />)}</>
})

export function InfiniteCanvas({ active = true, items, groups, selectedIds, focusArtworks, onSelect, onMoveEnd, onEdit, onDelete,
  onDuplicateDesign, onRenameDesign, onUpload, onImport, showGrid, onGenerate, onHelp, importing, previewsPaused }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const interaction = useRef<Interaction>()
  const touches = useRef(new Map<number, Point>())
  const spacePressed = useRef(false)
  const [{ view, range, drag, marquee }, setScene] = useState<Scene>({ view: initialView })
  const viewRef = useRef(initialView)
  const frame = useRef<number>()
  const size = useRef({ width: 0, height: 0 })
  const selected = useMemo(() => new Set(selectedIds), [selectedIds])
  const byId = useMemo(() => new Map(items.map(item => [item.id, item])), [items])
  const itemsRef = useRef(items)
  const initialFrame = useRef(false)
  const handledFocus = useRef<Props['focusArtworks']>()
  const [tool, setTool] = useState<Tool>('select')
  const [dragOver, setDragOver] = useState(false)
  const [panning, setPanning] = useState(false)
  const [, forceCursor] = useState(0)
  const [cardMenu, setCardMenu] = useState<{ id: string; x: number; y: number }>()
  const menuItem = cardMenu && byId.get(cardMenu.id)

  // Capture a coherent snapshot at most once per display frame, regardless of
  // how many input events arrived. Pointer-up also flushes the final position.
  const paint = useCallback(() => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
    const camera = viewRef.current
    const dimensions = size.current
    const active = interaction.current
    const offset = active?.type === 'nodes' ? { group: active.group, x: active.x, y: active.y } : undefined
    const selection = active?.type === 'marquee' ? {
      left: Math.min(active.sx, active.cx), top: Math.min(active.sy, active.cy),
      width: Math.abs(active.cx - active.sx), height: Math.abs(active.cy - active.sy)
    } : undefined
    setScene(previous => ({
      view: camera, range: canvasWindow(previous.range, camera, dimensions, offset), drag: offset, marquee: selection
    }))
  }, [])
  const schedulePaint = useCallback(() => {
    frame.current ??= requestAnimationFrame(paint)
  }, [paint])
  const setView = useCallback((value: Viewport | ((current: Viewport) => Viewport)) => {
    // Update synchronously so high-frequency wheel and pinch deltas accumulate.
    viewRef.current = typeof value === 'function' ? value(viewRef.current) : value
    schedulePaint()
  }, [schedulePaint])

  const frameBounds = useCallback((targets: CanvasItem[], maxZoom = 1.35) => {
    const rect = host.current?.getBoundingClientRect(); if (!rect || !targets.length) return
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const item of targets) {
      minX = Math.min(minX, item.x)
      minY = Math.min(minY, item.y)
      maxX = Math.max(maxX, item.x + item.width)
      maxY = Math.max(maxY, item.y + nodeHeight(item))
    }
    const contentW = Math.max(1, maxX - minX); const contentH = Math.max(1, maxY - minY)
    const marginX = clamp(rect.width * .14, 24, 160)
    const marginY = clamp(rect.height * .23, 54, 160)
    const zoom = clamp(Math.min((rect.width - marginX) / contentW, (rect.height - marginY) / contentH), .05, maxZoom)
    setView({ x: (rect.width - contentW * zoom) / 2 - minX * zoom, y: (rect.height - contentH * zoom) / 2 - minY * zoom, zoom })
  }, [setView])
  const fitAll = useCallback(() => {
    if (!items.length) { const rect = host.current?.getBoundingClientRect(); if (rect) setView({ x: rect.width / 2, y: rect.height / 2, zoom: 1 }); return }
    frameBounds(items)
  }, [items, frameBounds, setView])
  const fitSelection = useCallback(() => {
    const targets = items.filter(item => selected.has(item.id))
    if (targets.length) frameBounds(targets, 2)
  }, [items, selected, frameBounds])

  useLayoutEffect(() => {
    itemsRef.current = items
    if (!initialFrame.current && items.length) {
      initialFrame.current = true
      if (items.length === 1 || window.innerWidth < 768 || items.some(item => item.kind === 'design')) frameBounds(items)
    }
    // A sidebar jump can arrive before the canvas has loaded. Consume each
    // focus request once so a subsequent drag or MCP edit never recenters it.
    if (!focusArtworks || handledFocus.current === focusArtworks) return
    const item = byId.get(focusArtworks.ids[0])
    const rect = host.current?.getBoundingClientRect()
    if (!item || !rect) return
    handledFocus.current = focusArtworks
    if (focusArtworks.fit) {
      const ids = new Set(focusArtworks.ids)
      frameBounds(items.filter(item => ids.has(item.id)))
      return
    }
    setView(current => ({
      ...current,
      x: rect.width / 2 - (item.x + item.width / 2) * current.zoom,
      y: rect.height / 2 - (item.y + nodeHeight(item) / 2) * current.zoom
    }))
  }, [items, byId, focusArtworks, frameBounds, setView])

  useLayoutEffect(() => {
    const node = host.current
    if (!node) return
    let previousWidth = node.clientWidth
    let previousHeight = node.clientHeight
    size.current = { width: previousWidth, height: previousHeight }
    paint()
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      const dx = width - previousWidth, dy = height - previousHeight
      size.current = { width, height }
      previousWidth = width
      previousHeight = height
      if (!dx && !dy) return
      setCardMenu(undefined)
      if (window.innerWidth < 768 && itemsRef.current.length) frameBounds(itemsRef.current)
      else setView(current => ({ ...current, x: current.x + dx / 2, y: current.y + dy / 2 }))
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      frame.current = undefined
    }
  }, [frameBounds, paint, setView])

  const zoomAtCenter = useCallback((factor: number) => {
    const { width, height } = size.current
    setView(v => zoomAt(v, factor, width / 2, height / 2))
  }, [setView])
  const cancelInteraction = useCallback(() => {
    touches.current.clear()
    interaction.current = undefined
    spacePressed.current = false
    setPanning(false)
    paint()
  }, [paint])
  useEffect(() => {
    if (!active) {
      cancelInteraction()
      setCardMenu(undefined)
      return
    }
    const editable = (target: EventTarget | null) => target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable)
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || editable(event.target)) return
      if (event.code === 'Space' && event.target instanceof HTMLButtonElement && event.target.matches(':focus-visible')) return
      if (event.code === 'Space') { event.preventDefault(); if (event.repeat) return; spacePressed.current = true; forceCursor(value => value + 1) }
      if (event.key.toLowerCase() === 'v') setTool('select')
      if (event.key.toLowerCase() === 'h') setTool('hand')
      if (event.key === 'Escape') { cancelInteraction(); onSelect([]); setCardMenu(undefined) }
      if (event.key === '1' && !event.shiftKey) setView(v => ({ ...v, zoom: 1 }))
      if ((event.code === 'Digit1' && event.shiftKey) || event.key === '0') fitAll()
      if (event.code === 'Digit2' && event.shiftKey) fitSelection()
      if (event.key === '=' || event.key === '+') zoomAtCenter(1.25)
      if (event.key === '-') zoomAtCenter(.8)
    }
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') { spacePressed.current = false; forceCursor(value => value + 1) } }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [active, fitAll, fitSelection, onSelect, setView, zoomAtCenter, cancelInteraction])

  useEffect(() => {
    const node = host.current; if (!node) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      if (event.ctrlKey || event.metaKey) {
        const rect = node.getBoundingClientRect()
        setView(zoomAt(viewRef.current, Math.exp(-event.deltaY * .006), event.clientX - rect.left, event.clientY - rect.top))
      } else if (event.shiftKey && !event.deltaX) setView(v => ({ ...v, x: v.x - event.deltaY }))
      else setView(v => ({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY }))
    }
    node.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('blur', cancelInteraction)
    return () => {
      node.removeEventListener('wheel', wheel)
      window.removeEventListener('blur', cancelInteraction)
    }
  }, [setView, cancelInteraction])

  const pinchPoints = () => {
    const [first, second] = touches.current.values()
    const rect = host.current?.getBoundingClientRect()
    if (!first || !second || !rect) return
    return {
      x: (first.x + second.x) / 2 - rect.left,
      y: (first.y + second.y) / 2 - rect.top,
      distance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y))
    }
  }
  const beginPinch = () => {
    const points = pinchPoints()
    if (!points) return false
    const current = viewRef.current
    interaction.current = {
      type: 'pinch', distance: points.distance, zoom: current.zoom,
      focusX: (points.x - current.x) / current.zoom, focusY: (points.y - current.y) / current.zoom
    }
    schedulePaint()
    setPanning(true)
    return true
  }
  const registerTouch = (event: React.PointerEvent) => {
    if (event.pointerType !== 'touch') return false
    touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    host.current?.setPointerCapture(event.pointerId)
    return beginPinch()
  }

  const beginPan = (event: React.PointerEvent) => {
    event.preventDefault()
    host.current?.setPointerCapture(event.pointerId); setPanning(true)
    interaction.current = { type: 'pan', sx: event.clientX, sy: event.clientY, x: viewRef.current.x, y: viewRef.current.y }
  }
  const startCanvas = (event: React.PointerEvent<HTMLDivElement>) => {
    if (registerTouch(event)) return
    if (event.pointerType === 'touch') { onSelect([]); beginPan(event); return }
    if (event.button === 1 || spacePressed.current || tool === 'hand') { beginPan(event); return }
    if (event.button !== 0) return
    const rect = host.current!.getBoundingClientRect(); const sx = event.clientX - rect.left; const sy = event.clientY - rect.top
    if (!event.shiftKey) onSelect([])
    event.currentTarget.setPointerCapture(event.pointerId)
    interaction.current = { type: 'marquee', sx, sy, cx: sx, cy: sy }
    schedulePaint()
  }
  const startNode = (event: React.PointerEvent, item: CanvasItem, card: HTMLElement) => {
    if (event.pointerType === 'touch') {
      event.stopPropagation()
      if (registerTouch(event)) return
    }
    if (event.button === 1 || spacePressed.current || tool === 'hand') { event.stopPropagation(); beginPan(event); return }
    if (event.button !== 0) return
    event.stopPropagation()
    let next = selected
    if (event.shiftKey) {
      next = new Set(selected)
      if (next.has(item.id)) next.delete(item.id)
      else next.add(item.id)
    } else if (!selected.has(item.id)) next = new Set([item.id])
    if (next !== selected) onSelect([...next])
    if (!next.has(item.id)) return
    if (event.pointerType !== 'touch') card.setPointerCapture(event.pointerId)
    const origins = new Map<string, Point>()
    for (const id of next) {
      const origin = byId.get(id)
      if (origin) origins.set(id, { x: origin.x, y: origin.y })
    }
    interaction.current = { type: 'nodes', sx: event.clientX, sy: event.clientY, group: { anchor: item.id, origins }, x: 0, y: 0 }
  }
  const move = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') {
      if (!touches.current.has(event.pointerId)) return
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    }
    const active = interaction.current; if (!active) return
    if (active.type === 'pinch') {
      const points = pinchPoints()
      if (!points) return
      const zoom = clamp(active.zoom * points.distance / active.distance, .05, 4)
      setView({ x: points.x - active.focusX * zoom, y: points.y - active.focusY * zoom, zoom })
      return
    }
    if (active.type === 'pan') setView(v => ({ ...v, x: active.x + event.clientX - active.sx, y: active.y + event.clientY - active.sy }))
    if (active.type === 'nodes') {
      active.x = (event.clientX - active.sx) / viewRef.current.zoom
      active.y = (event.clientY - active.sy) / viewRef.current.zoom
      schedulePaint()
    }
    if (active.type === 'marquee') {
      const rect = host.current!.getBoundingClientRect()
      active.cx = event.clientX - rect.left
      active.cy = event.clientY - rect.top
      schedulePaint()
    }
  }
  const end = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = interaction.current
    if (event.pointerType === 'touch') {
      if (!touches.current.delete(event.pointerId)) return
      if (active?.type === 'pinch' && touches.current.size) {
        if (beginPinch()) return
        const [remaining] = touches.current.values()
        const current = viewRef.current
        interaction.current = { type: 'pan', sx: remaining.x, sy: remaining.y, x: current.x, y: current.y }
        return
      }
    }
    if (!active) return
    const current = viewRef.current
    if (active.type === 'nodes' && event.type !== 'pointercancel') {
      const dx = (event.clientX - active.sx) / current.zoom
      const dy = (event.clientY - active.sy) / current.zoom
      if (dx || dy) onMoveEnd(moveGroup(active.group, dx, dy))
    }
    if (active.type === 'marquee' && event.type !== 'pointercancel') {
      const rect = host.current!.getBoundingClientRect()
      const cx = event.clientX - rect.left, cy = event.clientY - rect.top
      const left = (Math.min(active.sx, cx) - current.x) / current.zoom
      const top = (Math.min(active.sy, cy) - current.y) / current.zoom
      const right = (Math.max(active.sx, cx) - current.x) / current.zoom
      const bottom = (Math.max(active.sy, cy) - current.y) / current.zoom
      const hit = items.filter(item => item.x < right && item.x + item.width > left && item.y < bottom && item.y + nodeHeight(item, range?.edge === 96) > top).map(item => item.id)
      onSelect(event.shiftKey ? Array.from(new Set([...selectedIds, ...hit])) : hit)
    }
    interaction.current = undefined
    setPanning(false)
    paint()
  }
  const cursor = panning ? 'cursor-grabbing' : spacePressed.current || tool === 'hand' ? 'cursor-grab' : 'cursor-default'

  const openCardMenu = (event: React.MouseEvent, item: CanvasItem) => {
    event.preventDefault()
    event.stopPropagation()
    const rect = host.current?.getBoundingClientRect()
    if (!rect) return
    onSelect([item.id])
    setCardMenu({
      id: item.id,
      x: Math.max(0, Math.min(event.clientX - rect.left, rect.width - 214)),
      y: Math.max(0, Math.min(event.clientY - rect.top, rect.height - (item.kind === 'design' ? 166 : 92)))
    })
  }

  const cardAt = (event: React.SyntheticEvent) => {
    const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-artwork],[data-design]') : null
    const item = card && byId.get(card.dataset.design ?? card.dataset.artwork!)
    return card && item && { card, item }
  }
  const worldStyle = {
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, transformOrigin: '0 0',
    '--drag-offset': drag ? `translate(${drag.x}px, ${drag.y}px)` : undefined
  } as CSSProperties
  const grid = 24 * view.zoom * Math.max(1, 2 ** Math.ceil(Math.log2(.5 / view.zoom)))

  return <div ref={host} tabIndex={0} aria-label="创作画布"
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = active && !importing ? 'copy' : 'none'
      if (active && !importing) setDragOver(true)
    }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragOver(false)
    }}
    onDrop={event => {
      event.preventDefault()
      setDragOver(false)
      if (!active || importing) return
      const rect = event.currentTarget.getBoundingClientRect()
      const camera = viewRef.current
      onImport(Array.from(event.dataTransfer.files), {
        x: (event.clientX - rect.left - camera.x) / camera.zoom, y: (event.clientY - rect.top - camera.y) / camera.zoom
      })
    }}
    onPointerDown={startCanvas} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onContextMenu={event => event.preventDefault()} className={`relative h-full w-full touch-none overflow-hidden bg-[#f9fafb] outline-none ${cursor}`}>
    {/* Pan a single tiled surface by at most one cell without repainting the whole grid. */}
    {showGrid && <div className="pointer-events-none absolute will-change-transform" style={{
      inset: -grid, transform: `translate(${view.x % grid}px, ${view.y % grid}px)`,
      backgroundImage: 'radial-gradient(circle, #d8dce2 .85px, transparent 1.05px)', backgroundSize: `${grid}px ${grid}px`
    }} />}
    {!items.length && <div className="canvas-halo" />}
    <div className={`absolute left-0 top-0 will-change-transform ${tool === 'hand' || spacePressed.current ? 'cursor-grab' : 'cursor-move'}`} style={worldStyle}
      onPointerDown={event => { const hit = cardAt(event); if (hit) startNode(event, hit.item, hit.card) }}
      onDoubleClick={event => { const hit = cardAt(event); if (hit) onEdit(hit.item) }}
      onContextMenu={event => { const hit = cardAt(event); if (hit) openCardMenu(event, hit.item) }}>
      {range && <CanvasList items={items} selected={selected} groups={groups} range={range} previewsPaused={previewsPaused} />}
    </div>
    {cardMenu && menuItem && <div className="absolute inset-0 z-40" onPointerDown={event => { event.stopPropagation(); setCardMenu(undefined) }}>
      <div className="command-list" style={{ left: cardMenu.x, top: cardMenu.y }} onPointerDown={event => event.stopPropagation()}
        onClick={() => setCardMenu(undefined)}>
        <button autoFocus onClick={() => onEdit(menuItem)}><Pencil />{menuItem.kind === 'design' ? '编辑设计稿' : '编辑'}</button>
        {menuItem.kind === 'design' && <>
          <button onClick={() => onDuplicateDesign(menuItem)}><Copy />复制设计稿</button>
          <button onClick={() => onRenameDesign(menuItem)}><TextCursorInput />重命名设计稿</button>
        </>}
        <hr />
        <button className="danger" onClick={() => onDelete(menuItem)}><Trash2 />{menuItem.kind === 'design' ? '删除设计稿' : '删除'}</button>
      </div>
    </div>}
    {marquee && <div className="pointer-events-none absolute border border-blue-500 bg-blue-500/10" style={marquee} />}
    {!items.length && <div className="canvas-welcome">
      <img src={photos} alt="" draggable={false} />
      <h2>从一张图片开始</h2>
      <p>拖放图片到画布，或用文字生成新图片</p>
      <div className="flex items-center gap-3" onPointerDown={event => event.stopPropagation()}>
        <Button variant="outline" disabled={importing} onClick={onUpload}>{importing ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowDownToLine className="size-4" />}导入图片</Button>
        <Button onClick={onGenerate}><Sparkles className="size-4" />AI 生图</Button>
      </div>
    </div>}
    <div className="canvas-tools floating-tools" role="group" aria-label="画布工具" onPointerDown={event => event.stopPropagation()}>
      <button aria-pressed={tool === 'select'} aria-label="选择工具" title="选择工具 (V)" onClick={() => setTool('select')}><MousePointer2 /></button>
      <button aria-pressed={tool === 'hand'} aria-label="抓手工具" title="抓手工具 (H)" onClick={() => setTool('hand')}><Hand /></button>
      <div className="bar-divider" />
      <button title="缩小 (-)" aria-label="缩小" onClick={() => zoomAtCenter(.8)} disabled={view.zoom <= .05}><Minus /></button>
      <button className="zoom-value" onClick={() => setView(v => ({ ...v, zoom: 1 }))} title="原始比例 (1)">{Math.round(view.zoom * 100)}%</button>
      <button title="放大 (+)" aria-label="放大" onClick={() => zoomAtCenter(1.25)} disabled={view.zoom >= 4}><Plus /></button>
      <div className="bar-divider" />
      <button onClick={fitAll} aria-label="适配全部" title="适配全部 (Shift+1)" disabled={!items.length}><Focus /></button>
      <button onClick={fitSelection} disabled={!selectedIds.length} aria-label="适配选中" title="适配选中 (Shift+2)"><Scan /></button>
    </div>
    <button className="canvas-help chrome-icon" aria-label="键盘快捷键" title="键盘快捷键" onPointerDown={event => event.stopPropagation()} onClick={onHelp}>
      <Keyboard />
    </button>
    {dragOver && <div className="canvas-drop" role="status"><span>松开以导入图片</span></div>}
  </div>
}
