import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { StudioDatabase } from '../electron/database'
import { PosterPreviewCache } from '../electron/poster-preview-cache'
import { prepareLayer } from '../electron/poster-render'
import { PosterService } from '../electron/poster-service'
import { encodePreviewPng } from '../electron/preview-png'

async function pixels(source: string | Buffer) {
  const image = await loadImage(source)
  const ctx = createCanvas(image.width, image.height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  return Buffer.from(ctx.getImageData(0, 0, image.width, image.height).data)
}

test('fast PNG previews decode to the same RGBA as native PNG, including partial transparency', async () => {
  for (const [w, h] of [[1, 1], [1, 32], [17, 9], [800, 799], [1281, 1280]]) {
    const canvas = createCanvas(w, h)
    const ctx = canvas.getContext('2d')
    const sample = ctx.createImageData(w, h)
    for (let i = 0; i < sample.data.length; i++) sample.data[i] = (i * 71 + Math.floor(i / 11)) % 256
    ctx.putImageData(sample, 0, 0)
    const fast = await pixels(await encodePreviewPng(canvas))
    const native = await pixels(await canvas.encode('png'))
    assert.ok(fast.equals(native), `${w}×${h}`)
  }
})

test('preview cache coalesces overlapping loads, evicts by recency and never retains failed or oversized layers', async () => {
  const cache = new PosterPreviewCache(80) // fits two 3×3 rasters and their keys
  let loads = 0
  const read = (id: string, size = 3) => cache.get(id, async () => {
    loads++
    return { image: createCanvas(size, size), width: size, height: size, bytes: size * size * 4 }
  })
  const [a, same] = await Promise.all([read('a'), read('a')])
  assert.equal(a, same)
  await read('b')
  assert.equal(await read('a'), a)
  await read('c')
  assert.equal(await read('a'), a)
  await read('b')
  assert.equal(loads, 4)
  await read('d', 5)
  await read('d', 5)
  assert.equal(loads, 6)
  await assert.rejects(cache.get('e', async () => { throw new Error('decode error') }), /decode error/)
  await read('e')
  assert.equal(loads, 7)
})

test('large previews fit the layer budget while exports and cover positioning retain native dimensions', async () => {
  const source = await createCanvas(2048, 1536).encode('png')
  const preview = await prepareLayer(source, undefined, true)
  const full = await prepareLayer(source)
  assert.deepEqual([preview.width, preview.height], [2048, 1536])
  assert.deepEqual([full.image.width, full.image.height], [2048, 1536])
  assert.ok(preview.bytes * 25 < 96 * 1024 * 1024)
  const small = await createCanvas(1024, 768).encode('png')
  const layer = await prepareLayer(small, undefined, true)
  assert.equal(layer.bytes, 1024 * 768 * 4 + small.byteLength)
})

async function setup(t: TestContext, count: number) {
  const root = await mkdtemp(join(tmpdir(), 'chutu-poster-preview-'))
  const db = await StudioDatabase.open(join(root, 'studio.db'))
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }) })
  const service = new PosterService(db, root, () => {})
  await db.saveArtworks(Array.from({ length: count + 1 }, (_, i) => {
    const canvas = createCanvas(96, 64)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = `rgb(${i * 12}, 90, 70)`
    if (i === 0) ctx.fillRect(24, 16, 48, 32)
    else ctx.fillRect(0, 0, 96, 64)
    return {
      id: `pic${i}`, canvasId: 'default-canvas', src: canvas.toDataURL('image/png'),
      prompt: 'sample', createdAt: i + 1, x: 0, y: 0, width: 320
    }
  }))
  const { artworkId, revision } = await service.open('pic0')
  const poster = await service.edit({ artworkId, revision, operations: [
    { op: 'set_size', width: 240, height: 160 },
    ...Array.from({ length: count }, (_, i) => ({ op: 'add_image', layerId: `layer${i}`, artworkId: `pic${i + 1}` }))
  ] })
  return { service, db, poster, artworkId }
}

test('twenty layers reuse decoded versions across movement, masks, pixel edits and history, never for export', async t => {
  const { db, service, poster, artworkId } = await setup(t, 20)
  const reads = t.mock.method(db, 'getPosterLayerBytes')
  const tileReads = t.mock.method(db, 'getPosterPixelTiles')
  const layerId = 'image:layer19'
  const target = { revision: poster.revision, layerId }
  const [first] = await Promise.all([service.preview(artworkId), service.preview(artworkId)])
  assert.equal(reads.mock.callCount(), 20)
  for (let i = 0; i < 4; i++) {
    await service.preview(artworkId, 'current', { ...target, box: { x: i, y: i, width: 100, height: 100 }, rotation: 30 * i })
  }
  const planes = await service.transformPlanes(artworkId, 'current', target)
  assert.equal(planes.over, undefined)
  assert.equal(reads.mock.callCount(), 20)
  const stroke = { radius: 0.1, points: [{ x: 0.5, y: 0.5 }] }
  const masked = await service.edit({ artworkId, revision: poster.revision, operations: [
    { op: 'paint_layer_mask', layerId, stroke: { ...stroke, mode: 'hide' } }
  ] })
  await assert.rejects(service.transformPlanes(artworkId, 'current', target), /海报已更新/)
  const beforeMask = reads.mock.callCount()
  const afterMask = await service.preview(artworkId)
  assert.ok(afterMask.src !== first.src)
  const maskedPlanes = await service.transformPlanes(artworkId, 'current', { ...target, revision: masked.revision })
  assert.ok(maskedPlanes.layer !== planes.layer)
  assert.equal(reads.mock.callCount(), beforeMask + 1)
  await service.paintLayerPixels({ artworkId, revision: masked.revision, layerId,
    stroke: { type: 'brush', radius: 0.1, points: [{ x: 0.2, y: 0.2 }], color: '#ff00ff', opacity: 1 } })
  const beforePaint = reads.mock.callCount()
  const beforeTiles = tileReads.mock.callCount()
  const painted = await service.preview(artworkId)
  assert.ok(painted.src !== afterMask.src)
  await service.preview(artworkId)
  assert.equal(reads.mock.callCount(), beforePaint + 1)
  assert.equal(tileReads.mock.callCount(), beforeTiles + 1)
  const history = service.getEditorHistory(artworkId)
  await service.navigateEditorHistory(artworkId, history.revision, history.cursor - 2)
  assert.ok((await service.preview(artworkId)).src === first.src)
  await service.navigateEditorHistory(artworkId, service.getEditorHistory(artworkId).revision, history.cursor)
  assert.ok((await service.preview(artworkId)).src === painted.src)
  assert.equal(reads.mock.callCount(), beforePaint + 1)
  await service.export(artworkId, { size: 'current', format: 'png' })
  assert.equal(reads.mock.callCount(), beforePaint + 21)
})

test('transform planes recompose in document order and track changes on either side of the selected layer', async t => {
  const { service, artworkId, poster } = await setup(t, 3)
  const selected = 'image:layer1'
  const base = await service.edit({ artworkId, revision: poster.revision, operations: [
    { op: 'set_image', layerId: 'layer2', layer: { x: 120 } },
    { op: 'paint_layer_mask', layerId: selected, stroke: { mode: 'hide', radius: 0.2, points: [{ x: 0.3, y: 0.5 }] } }
  ] })
  const planes = (revision: number) => service.transformPlanes(artworkId, 'current', { revision, layerId: selected })
  const original = await planes(base.revision)
  assert.deepEqual(original.sourceBox, { x: 0, y: 0, width: 1, height: 1 })
  const moved = await service.edit({ artworkId, revision: base.revision, operations: [
    { op: 'set_image', layerId: 'layer1', layer: { x: 48, y: 48, rotation: 90, opacity: 0.8 } }
  ] })
  const movedPlanes = await planes(moved.revision)
  assert.deepEqual(movedPlanes, { ...original, revision: moved.revision })
  const { x, y, width, height } = moved.imageLayers[1]
  const ctx = createCanvas(240, 160).getContext('2d')
  ctx.drawImage(await loadImage(original.under), 0, 0)
  ctx.save()
  ctx.translate(x + width / 2, y + height / 2)
  ctx.rotate(Math.PI / 2)
  ctx.globalAlpha = 0.8
  ctx.drawImage(await loadImage(original.layer), -width / 2, -height / 2)
  ctx.restore()
  ctx.drawImage(await loadImage(original.over!), 0, 0)
  const composite = Buffer.from(ctx.getImageData(0, 0, 240, 160).data)
  assert.ok(composite.equals(await pixels((await service.preview(artworkId)).src)))
  const reordered = await service.edit({ artworkId, revision: moved.revision, operations: [
    { op: 'reorder_layers', order: ['subject', 'image:layer2', selected, 'image:layer0'] }
  ] })
  const changed = await planes(reordered.revision)
  assert.ok(changed.under !== original.under && changed.over !== original.over)
  assert.ok(changed.layer === original.layer)
})

test('subject planes respect the original transparency bounds when enabling masks', async t => {
  const { service, artworkId, poster } = await setup(t, 0)
  const planes = (revision: number) => service.transformPlanes(artworkId, 'current', { revision, layerId: 'subject' })
  const cropped = await planes(poster.revision)
  const layer = await loadImage(cropped.layer)
  assert.deepEqual([layer.width, layer.height], [48, 32])
  assert.deepEqual(cropped.sourceBox, { x: 0, y: 0, width: 1, height: 1 })
  const masked = await service.edit({ artworkId, revision: poster.revision, operations: [
    { op: 'set_layer_mask', layerId: 'subject', base: { type: 'reveal' } }
  ] })
  const full = await planes(masked.revision)
  const image = await loadImage(full.layer)
  assert.deepEqual([image.width, image.height], [96, 64])
  assert.deepEqual(full.sourceBox, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 })
})
