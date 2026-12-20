import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canvasWindow, moveGroup, nodeHeight, thumbnailEdge, visibleCard, zoomAt } from '../src/lib/canvas-viewport'

const size = { width: 1280, height: 800 }
const view = { x: 120, y: 90, zoom: 1 }
const card = (id: string, x: number, y: number) => ({ id, x, y, width: 320 })

test('large canvases mount only visible cards and a buffer, preserving the original stacking order', () => {
  const items = Array.from({ length: 10000 }, (_, i) => card(String(i), (i % 100 - 50) * 360, (Math.floor(i / 100) - 50) * 415))
  const frame = canvasWindow(undefined, view, size)
  const visible = items.filter(item => visibleCard(item, frame))
  assert.ok(visible.length > 0 && visible.length < 40)
  assert.ok(visible.some(item => item.id === '5050'))
  assert.deepEqual(visible, [...visible].sort((a, b) => Number(a.id) - Number(b.id)))
  assert.equal(canvasWindow(frame, { ...view, x: -24, y: 180 }, size), frame)
  assert.notEqual(canvasWindow(frame, { ...view, x: -1120 }, size), frame)
  assert.notEqual(canvasWindow(frame, view, { width: 1860, height: 1050 }), frame)
})

test('pan, zoom and resize never cull cards that intersect the viewport', () => {
  let frame = canvasWindow(undefined, view, size)
  for (let index = 0; index < 100; index++) {
    const camera = { x: index * 27 - 1030, y: index * -19 + 615, zoom: .05 + (index % 40) / 10 }
    const screen = { width: size.width + index * 2, height: size.height - index }
    frame = canvasWindow(frame, camera, screen)
    for (let i = 0; i < 600; i++) {
      const item = card(String(i), (i % 30 - 10) * 360, (Math.floor(i / 30) - 8) * 415)
      const left = camera.x + item.x * camera.zoom
      const top = camera.y + item.y * camera.zoom
      if (left < screen.width && left + item.width * camera.zoom > 0 &&
          top < screen.height && top + nodeHeight(item, frame.edge === 96) * camera.zoom > 0) {
        assert.ok(visibleCard(item, frame))
      }
    }
  }
})

test('off-screen selected cards move into view during a drag, with exact final shifts and a pinned capture target', () => {
  const anchor = card('anchor', 128, 96)
  const distant = card('distant', 4096, 128)
  const stationary = card('still', 4096, 128)
  const group = { anchor: anchor.id, origins: new Map([[anchor.id, anchor], [distant.id, distant]]) }
  const frame = canvasWindow(undefined, view, size)
  assert.equal(visibleCard(distant, frame), false)
  const moved = canvasWindow(frame, view, size, { group, x: -4000, y: 0 })
  assert.equal(visibleCard(distant, moved), true)
  assert.equal(visibleCard(stationary, moved), false)
  assert.equal(visibleCard(anchor, moved), true)
  assert.equal(canvasWindow(moved, view, size, { group, x: -4001, y: 2 }), moved)
  assert.equal(visibleCard(distant, canvasWindow(moved, view, size)), false)
  assert.deepEqual(moveGroup(group, -4000.5, 7.25), [
    { id: 'anchor', x: -3872.5, y: 103.25 }, { id: 'distant', x: 95.5, y: 135.25 }
  ])
  assert.equal(anchor.x, 128)
})

test('cursor-centered wheel deltas accumulate and thumbnail requests stay stable near zoom thresholds', () => {
  const next = zoomAt(zoomAt(view, 1.1, 100, 180), 1.2, 100, 180)
  assert.equal(next.zoom, 1.32)
  assert.ok(Math.abs((100 - next.x) / next.zoom - (100 - view.x)) < 1e-8)
  assert.ok(Math.abs((180 - next.y) / next.zoom - (180 - view.y)) < 1e-8)
  assert.equal(zoomAt(next, .0001, 10, 89).zoom, .05)
  assert.equal(zoomAt(next, 100, 10, 89).zoom, 4)
  assert.equal(thumbnailEdge(.1), 96)
  assert.equal(thumbnailEdge(.23, 96), 96)
  assert.equal(thumbnailEdge(.23, 384), 384)
  assert.equal(thumbnailEdge(1), 384)
  assert.equal(thumbnailEdge(1.3), 768)
  assert.equal(thumbnailEdge(1.1, 768), 768)
  assert.equal(thumbnailEdge(3), 0)
  assert.equal(thumbnailEdge(2.4, 0), 0)
})
