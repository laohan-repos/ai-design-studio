import assert from 'node:assert/strict'
import { test } from 'node:test'
import { designCaptionHeight, nodeHeight, visibleCard } from '../src/lib/canvas-viewport'
import { createDesignThumbnails } from '../src/lib/design-thumbnails'

test('design culling, framing and hit testing include the variable-height composite and caption', () => {
  const design = { id: 'design:portrait', kind: 'design' as const, x: 0, y: 0, width: 320, height: 480 }
  const frame = { bounds: { left: 0, top: 450, right: 320, bottom: 650 }, edge: 384 as const }
  assert.equal(nodeHeight(design), 480 + designCaptionHeight)
  assert.equal(nodeHeight(design, true), 480)
  assert.ok(visibleCard(design, frame))
  assert.ok(!visibleCard({ ...design, height: 160 }, frame))
  const caption = { ...frame, bounds: { ...frame.bounds, top: 495 } }
  assert.ok(visibleCard(design, caption))
  assert.ok(!visibleCard(design, { ...caption, edge: 96 }))
})

test('design thumbnails share work, cancel offscreen requests and ignore late revisions', async () => {
  const renders = new Map<string, (url: string) => void>()
  let calls = 0
  const subscribe = createDesignThumbnails((id, revision) => {
    calls++
    return new Promise<string>(resolve => renders.set(id + revision, resolve))
  })
  const canvas: string[] = [], sidebar: string[] = []
  const cancelOld = subscribe('B', 1, url => canvas.push(url))
  const cancelSidebar = subscribe('B', 1, url => sidebar.push(url))
  assert.equal(calls, 1)
  cancelOld()
  cancelSidebar()
  subscribe('B', 2, url => canvas.push(url))
  subscribe('B', 2, url => sidebar.push(url))
  const cancelHidden = subscribe('offscreen', 1, () => assert.fail())
  subscribe('C', 1, url => canvas.push(url))
  assert.equal(calls, 2)
  cancelHidden()
  renders.get('B2')!('latest')
  await Promise.resolve()
  assert.equal(calls, 3)
  renders.get('B1')!('stale')
  renders.get('C1')!('another')
  await Promise.resolve()
  assert.deepEqual(canvas, ['latest', 'another'])
  assert.deepEqual(sidebar, ['latest'])
  assert.ok(!renders.has('offscreen1'))
  subscribe('B', 2, url => sidebar.push(url))
  assert.equal(calls, 3)
  assert.deepEqual(sidebar, ['latest', 'latest'])
})

test('thumbnail failures can retry and least recently used entries are evicted', async () => {
  let calls = 0
  const subscribe = createDesignThumbnails(async id => {
    if (++calls === 1) throw new Error('read failed')
    return id
  })
  const get = (id: string) => new Promise<string>(receive => subscribe(id, 1, receive))
  assert.equal(await get('A'), '')
  assert.equal(await get('A'), 'A')
  for (let i = 0; i < 47; i++) await get(String(i))
  await get('A')
  await get('last')
  await get('A')
  assert.equal(calls, 50)
  await get('0')
  assert.equal(calls, 51)
})
