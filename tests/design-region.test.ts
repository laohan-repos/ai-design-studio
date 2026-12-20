import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import { desktopEdit, editDesign } from '../electron/design-editing'
import { PosterService } from '../electron/poster-service'
import type { PosterOperation } from '../src/lib/poster'
import { PosterStrokeQueue } from '../src/lib/poster-strokes'
import { testDatabase } from './test-database'

const selection = { include: [{ type: 'rectangle', box: { x: .25, y: .25, width: .5, height: .5 } }], feather: 0 }
const redraw = { layerId: 'subject', mode: 'redraw', prompt: '蓝色', modelId: 'test', selection }
const background = { op: 'set_background', background: { type: 'solid', color: '#334455' } } as const

function image(color: string) {
  const canvas = createCanvas(80, 80)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 80, 80)
  ctx.fillStyle = 'white'
  ctx.fillRect(34, 34, 12, 12)
  return canvas
}

async function setup(t: TestContext, activeTool = 'pixel_preview') {
  const { root, open } = await testDatabase(t)
  const db = await open()
  const canvasId = 'default-canvas'
  await db.saveArtworks(['product', 'logo'].map((id, index) => ({
    id, canvasId, src: image(index ? 'green' : 'red').toDataURL('image/png'),
    prompt: id, x: index * 360, y: 0, width: 320, createdAt: 1
  })))
  const { designs } = db
  const { designId } = await designs.create({ artworkId: 'product', name: 'A' })
  const generation = { count: 0, during: async (): Promise<void> => {} }
  const editor = new PosterService(designs, root, () => {}, undefined, async () => {
    generation.count++
    await generation.during()
    return image('blue').encode('png')
  })
  let serial = 0
  const ai = (operation: PosterOperation) => editDesign(designs, {
    editor, created: () => {}, isBusy: () => true,
    selection: () => ({ canvasId, selectedArtworkIds: [], editingDesignId: designId, activeTool,
      activeLayerId: 'subject', pendingLayerId: 'subject', designBusy: true })
  }, { designId, expectedRevision: editor.get(designId).revision, requestId: 'request-' + ++serial, operations: [operation] })
  return { editor, designs, generation, ai, artworkId: designId, legacy: new PosterService(db, root, () => {}) }
}

test('queued desktop strokes stay ordered across concurrent AI edits on another layer', async t => {
  const { editor, designs, artworkId, ai } = await setup(t, 'pixel_brush')
  const queue = new PosterStrokeQueue(() => {}, error => assert.fail(String(error)))
  const paint = (x: number) => queue.enqueue(1, async revision => {
    await ai({ op: 'set_shadow', shadow: { opacity: x } })
    const result = await desktopEdit(designs, editor, { artworkId, revision, layerId: 'subject',
      stroke: { type: 'brush', color: '#000000', opacity: 1, radius: .05, points: [{ x, y: .5 }] } }, true)
    return result.revision
  })
  assert.deepEqual(await Promise.all([paint(.3), paint(.7)]), [3, 5])
  assert.equal(editor.get(artworkId).shadow.opacity, .7)
  const history = editor.getEditorHistory(artworkId)
  assert.deepEqual(history.entries.map(entry => entry.actor), ['user', 'ai', 'user', 'ai', 'user'])
})

test('a region preview survives AI sibling edits before generation, in flight, in comparison and at commit', async t => {
  const { editor, designs, generation, ai, artworkId } = await setup(t)
  await ai(background)
  generation.during = async () => {
    const conflict = await ai({ op: 'set_subject', subject: { opacity: .1 } })
    assert.ok(conflict.candidate)
    await ai({ op: 'set_shadow', shadow: { visible: true } })
  }
  const preview = await editor.previewLayerRegion({ ...redraw, artworkId, revision: 1 })
  await ai({ op: 'set_shadow', shadow: { opacity: .7 } })

  const save = designs.savePoster.bind(designs)
  let raced = false
  t.mock.method(designs, 'savePoster', async (...args: Parameters<typeof save>) => {
    if (!raced && args[2]?.label === '局部重绘') {
      raced = true
      await ai({ op: 'set_shadow', shadow: { color: '#334466' } })
    }
    return save(...args)
  })
  const [saved, repeated] = await Promise.all([editor.saveLayerRegion(preview.draftId), editor.saveLayerRegion(preview.draftId)])
  assert.deepEqual(saved, repeated)
  assert.equal(saved.revision, 6)
  assert.deepEqual(saved.shadow, { visible: true, opacity: .7, color: '#334466' })
  assert.deepEqual(saved.background, background.background)
  assert.equal(saved.subject.opacity, 1)
  assert.equal(generation.count, 1)
  assert.ok(saved.pixelLayers?.subject)
  const view = await editor.inspectLayerPixels({ artworkId, revision: 6, layerId: 'subject' })
  assert.equal(view.src, preview.src)
  assert.deepEqual(editor.getEditorHistory(artworkId).entries.map(entry => entry.actor), ['user', 'ai', 'ai', 'ai', 'ai', 'user'])
})

test('same-layer edits during generation and document changes after preview invalidate the patch', async t => {
  const { editor, artworkId, generation } = await setup(t)
  generation.during = async () => {
    await editor.edit({ artworkId, revision: 1, operations: [{ op: 'set_subject', subject: { x: 20 } }] })
  }
  await assert.rejects(editor.previewLayerRegion({ ...redraw, artworkId, revision: 1 }), /已更新/)
  const preview = await editor.previewLayerRegion({ mode: 'remove', selection, artworkId, layerId: 'subject', revision: 2 })
  await editor.edit({ artworkId, revision: 2, operations: [{ op: 'set_canvas_size', width: 450, height: 450 }] })
  await assert.rejects(editor.saveLayerRegion(preview.draftId), /已更新/)
  await editor.undo(artworkId, 3)
  await assert.rejects(editor.saveLayerRegion(preview.draftId), /已更新/)
  assert.equal(editor.get(artworkId).pixelLayers?.subject, undefined)
})

test('switching a background source and switching back never revives an old patch', async t => {
  const { editor, artworkId } = await setup(t)
  const replace = (revision: number, id: string) => editor.edit({ artworkId, revision,
    operations: [{ op: 'set_background', background: { type: 'image', artworkId: id } }] })
  await replace(1, 'logo')
  const input = { mode: 'remove', selection, artworkId, layerId: 'background', revision: 2 }
  const preview = await editor.previewLayerRegion(input)
  await replace(2, 'product')
  await assert.rejects(editor.saveLayerRegion(preview.draftId), /已更新/)
  await replace(3, 'logo')
  await assert.rejects(editor.saveLayerRegion(preview.draftId), /已更新/)
  await assert.rejects(editor.previewLayerRegion(input), /已更新/)
  assert.equal(editor.get(artworkId).pixelLayers?.background, undefined)
})

test('default poster previews still require the exact revision even for unrelated edits', async t => {
  const { legacy } = await setup(t)
  const { artworkId, revision } = await legacy.open('product')
  const target = { mode: 'remove', selection, artworkId, layerId: 'subject', revision }
  const preview = await legacy.previewLayerRegion(target)
  await legacy.edit({ artworkId, revision, operations: [background] })
  await assert.rejects(legacy.saveLayerRegion(preview.draftId), /已更新/)
  await assert.rejects(legacy.previewLayerRegion(target), /已更新/)
})
