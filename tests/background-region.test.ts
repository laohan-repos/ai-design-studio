import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { PosterService } from '../electron/poster-service'
import { testDatabase } from './test-database'

function solid(color: string) {
  const canvas = createCanvas(520, 280)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  return canvas
}

async function pixels(src: string | Buffer) {
  const frame = await loadImage(src)
  const context = createCanvas(frame.width, frame.height).getContext('2d')
  context.drawImage(frame, 0, 0)
  return (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data]
}

async function setup(t: TestContext) {
  const { root, open } = await testDatabase(t)
  const db = await open()
  const canvasId = 'default-canvas'
  await db.saveArtworks(['product', 'mark'].map((id, i) => ({
    id, canvasId, src: solid(i ? '#ffff00' : '#ff0000').toDataURL('image/png'),
    prompt: id, x: i * 500, y: 0, width: 320, createdAt: 1
  })))
  const { designId: artworkId } = await db.designs.create({ artworkId: 'product', name: 'A' })
  const editor = new PosterService(db.designs, root, () => {})
  const selection = {
    include: [{ type: 'rectangle', box: { x: .3, y: .2, width: .4, height: .6 } }],
    exclude: [{ type: 'ellipse', box: { x: .45, y: .4, width: .1, height: .2 } }], feather: .02
  }
  const target = { artworkId, revision: 1, layerId: 'subject', mode: 'redraw', prompt: 'blue', modelId: 'test', selection }
  return { db, root, open, artworkId, editor, target, blue: await solid('#0000ff').encode('png') }
}

test('redraw checkpoints survive restart, preserve existing strokes and exclusions, and merge only the selected layer', async t => {
  const { db, root, open, editor, target, artworkId, blue } = await setup(t)
  const panel = { artworkId, layerId: target.layerId }
  await editor.paintLayerPixels({ ...panel, revision: 1, stroke: {
    type: 'brush', color: '#00ff00', opacity: 1, radius: .06, points: [{ x: .16, y: .5 }]
  } })
  const input = { ...target, revision: 2 }
  const before = await editor.inspectLayerPixels(input)
  const { image, mask, basis } = await editor.prepareBackgroundRegion(input)
  assert.equal((await loadImage(image)).width, 1024)
  const alpha = await pixels(mask)
  assert.equal(alpha(512, 512)[3], 255)
  assert.equal(alpha(304, 512)[3], 0)
  const basisPath = join(root, 'basis.bin'), patchPath = join(root, 'patch.bin')
  await writeFile(basisPath, basis)
  db.close()

  const next = await open()
  const composer = new PosterService(next.designs, root, () => {})
  await composer.edit({ artworkId, revision: 2, operations: [{ op: 'set_shadow', shadow: { visible: true } }] })
  const view = await composer.finishBackgroundRegion(await readFile(basisPath), blue)
  assert.equal(view.revision, 2)
  assert.deepEqual([view.width, view.height], [520, 280])
  const pixel = await pixels(view.src)
  assert.deepEqual(pixel(10, 10), [255, 0, 0, 255])
  assert.deepEqual(pixel(83, 140), [0, 255, 0, 255])
  assert.deepEqual(pixel(200, 140), [0, 0, 255, 255])
  assert.deepEqual(pixel(260, 140), [255, 0, 0, 255])
  assert.equal(composer.get(artworkId).revision, 3)
  await writeFile(patchPath, view.patch)
  next.close()

  const again = await open()
  const applier = new PosterService(again.designs, root, () => {})
  const applied = await applier.applyBackgroundRegion(await readFile(patchPath))
  assert.equal(applied.revision, 4)
  assert.equal(applied.shadow.visible, true)
  assert.equal((await applier.inspectLayerPixels({ ...panel, revision: 4 })).src, view.src)
  await assert.rejects(applier.applyBackgroundRegion(view.patch), /已更新/)
  await applier.undo(artworkId, 4)
  assert.equal((await applier.inspectLayerPixels({ ...panel, revision: 5 })).src, before.src)
  assert.equal(applier.get(artworkId).shadow.visible, true)
})

test('a delayed redraw still previews a removed image layer but cannot paint a replacement or a deleted design', async t => {
  const { db, editor, target, artworkId, blue } = await setup(t)
  const add = (id: string) => ({ op: 'add_image', layerId: 'logo', artworkId: id })
  await editor.edit({ artworkId, revision: 1, operations: [add('mark')] })
  const { basis } = await editor.prepareBackgroundRegion({ ...target, revision: 2, layerId: 'image:logo' })
  await editor.edit({ artworkId, revision: 2, operations: [{ op: 'remove_image', layerId: 'logo' }, add('product')] })
  const { patch } = await editor.finishBackgroundRegion(basis, blue)
  await assert.rejects(editor.applyBackgroundRegion(patch), /已更新/)
  assert.equal(editor.get(artworkId).pixelLayers, undefined)
  await db.designs.delete(artworkId, 3)
  await db.deleteArtwork('mark')
  const preview = await editor.finishBackgroundRegion(basis, blue)
  const pixel = await pixels(preview.src)
  assert.deepEqual(pixel(10, 10), [255, 255, 0, 255])
  assert.deepEqual(pixel(200, 140), [0, 0, 255, 255])
  await assert.rejects(editor.applyBackgroundRegion(preview.patch))
})

test('background redraw rejects stale submissions, cancellation and application across a resize or undo', async t => {
  const { editor, target, artworkId, blue } = await setup(t)
  await assert.rejects(editor.prepareBackgroundRegion(target, AbortSignal.abort()))
  const { basis, validate } = await editor.prepareBackgroundRegion(target)
  validate()
  await assert.rejects(editor.finishBackgroundRegion(basis, blue, AbortSignal.abort()))
  await assert.rejects(editor.finishBackgroundRegion(basis, Buffer.from('invalid image')), /模型返回/)
  const { patch } = await editor.finishBackgroundRegion(basis, blue)
  await assert.rejects(editor.applyBackgroundRegion(basis), /重绘/)
  await editor.edit({ artworkId, revision: 1, operations: [{ op: 'set_size', width: 520, height: 280 }] })
  assert.throws(validate, /已更新/)
  await assert.rejects(editor.prepareBackgroundRegion(target), /已更新/)
  await assert.rejects(editor.applyBackgroundRegion(patch), /已更新/)
  await editor.undo(artworkId, 2)
  await assert.rejects(editor.applyBackgroundRegion(patch), /已更新/)
  assert.equal(editor.get(artworkId).pixelLayers, undefined)
})

test('default poster redraw results never rebase over another edit', async t => {
  const { db, root, target, blue } = await setup(t)
  const editor = new PosterService(db, root, () => {})
  const { artworkId, revision } = await editor.open('product')
  const { basis } = await editor.prepareBackgroundRegion({ ...target, artworkId, revision })
  await editor.edit({ artworkId, revision, operations: [{ op: 'set_shadow', shadow: { visible: true } }] })
  const { patch } = await editor.finishBackgroundRegion(basis, blue)
  await assert.rejects(editor.applyBackgroundRegion(patch), /已更新/)
})

test('legacy backgrounds following a mutable source cannot apply a stale redraw at the same poster revision', async t => {
  const { db, root, target, blue } = await setup(t)
  const editor = new PosterService(db, root, () => {})
  const { artworkId } = await editor.open('product')
  const poster = db.getPoster(artworkId)!
  poster.content.background = { type: 'image', artworkId: 'mark' }
  await db.savePoster({ ...poster, revision: 2 }, 1, { kind: 'layers', label: '旧版图片背景' })
  const { basis } = await editor.prepareBackgroundRegion({ ...target, artworkId, layerId: 'background', revision: 2 })
  await db.saveArtworkVersion({ artworkId: 'mark', id: 'changed', src: solid('#00ff00').toDataURL('image/png'),
    createdAt: Date.now(), prompt: 'green' })
  await db.applyArtworkVersion('mark', 'changed')
  assert.equal(editor.get(artworkId).revision, 2)
  const { patch, src } = await editor.finishBackgroundRegion(basis, blue)
  assert.deepEqual((await pixels(src))(10, 10), [255, 255, 0, 255])
  await assert.rejects(editor.applyBackgroundRegion(patch), /来源已更新/)
  assert.equal(editor.get(artworkId).pixelLayers, undefined)
})
