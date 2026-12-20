import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { PosterService } from '../electron/poster-service'
import { Database } from '../electron/sqlite'
import { describeEditorContext } from '../electron/editor-context'
import { testDatabase } from './test-database'

const canvasId = 'default-canvas'
const artworkId = 'subject'
function picture(id: string, color: string, parent = canvasId) {
  const bitmap = createCanvas(90, 74)
  const ctx = bitmap.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 90, 74)
  return { id, canvasId: parent, src: bitmap.toDataURL('image/png'), prompt: id, x: 0, y: 10, width: 320, createdAt: 1 }
}

async function setup(t: TestContext) {
  const { root, open } = await testDatabase(t)
  async function connect() {
    const db = await open()
    const editor = new PosterService(db.designs, root, () => {})
    const legacy = new PosterService(db, root, () => {})
    return { db, designs: db.designs, editor, legacy }
  }
  const current = await connect()
  await current.db.saveArtworks([picture(artworkId, 'red')])
  return { ...current, connect, root }
}
const bytes = async (editor: PosterService, id: string) => readFile((await editor.export(id, { size: 'current', format: 'png' })).path)
const paint = { layerId: 'subject', stroke: { type: 'brush', radius: 0.11, opacity: 1, color: '#02ae22', points: [{ x: .5, y: .5 }] } }
const background = (color: string) => ({ op: 'set_background', background: { type: 'solid', color } })
const mask = { op: 'paint_layer_mask', layerId: 'subject', stroke: { mode: 'hide', radius: 0.13, points: [{ x: .28, y: .33 }] } }

test('same source, isolated design timelines, previews and redo survive close without creating a default poster', async t => {
  const { db, designs, editor, connect } = await setup(t)
  const { designId: a } = await designs.create({ artworkId, name: 'A' })
  const { designId: b } = await designs.create({ artworkId, name: 'B' })
  assert.notEqual(a, b)
  assert.equal(db.getPoster(artworkId), undefined)
  assert.equal(describeEditorContext(db, { canvasId, selectedArtworkIds: [artworkId], editingDesignId: a }).target, null)
  const editPhoto = db.getEditorHistory(artworkId)
  for (const [id, color] of [[a, '#001122'], [b, '#335577']]) {
    await editor.edit({ artworkId: id, revision: 1, operations: [background(color), { op: 'set_size', width: 150, height: 190 }] })
  }
  const first = await bytes(editor, a)
  const second = await bytes(editor, b)
  assert.notDeepEqual(first, second)
  assert.notEqual(await editor.thumbnail(a, 2), await editor.thumbnail(b, 2))
  await editor.paintLayerPixels({ artworkId: a, revision: 2, ...paint })
  const painted = await bytes(editor, a)
  assert.notDeepEqual(painted, first)
  await editor.undo(a, 3)
  await designs.rename(b, '竖版')
  assert.deepEqual(await bytes(editor, a), first)
  assert.deepEqual(await bytes(editor, b), second)
  assert.deepEqual(db.getEditorHistory(artworkId), editPhoto)
  db.close()
  const next = await connect()
  assert.equal(next.designs.summary(b).name, '竖版')
  assert.equal(next.editor.getEditorHistory(a).cursor, 1)
  await next.editor.navigateEditorHistory(a, 4, 2)
  assert.deepEqual(await bytes(next.editor, a), painted)
  await next.editor.undo(b, 2)
  await next.editor.edit({ artworkId: b, revision: 3, operations: [mask] })
  await assert.rejects(next.editor.navigateEditorHistory(b, 4, 2), /找不到/)
  assert.deepEqual(await bytes(next.editor, a), painted)
  assert.equal(next.editor.get(a).revision, 5)
  assert.deepEqual(next.db.getEditorHistory(artworkId), editPhoto)
})

test('both designs remain editable and export independently after deleting their source and restarting', async t => {
  const { db, designs, editor, connect } = await setup(t)
  const { designId: a } = await designs.create({ artworkId, name: 'A' })
  const { designId: b } = await designs.create({ artworkId, name: 'B' })
  await editor.edit({ artworkId: a, revision: 1, operations: [{ op: 'set_size', width: 144, height: 180 }] })
  await editor.edit({ artworkId: b, revision: 1, operations: [{ op: 'set_size', width: 180, height: 144 }] })
  const [originalA, originalB] = [await bytes(editor, a), await bytes(editor, b)]
  await db.deleteArtwork(artworkId)
  db.close()

  const next = await connect()
  assert.equal(next.db.getArtworkReference(artworkId), undefined)
  assert.equal(next.designs.list(canvasId).length, 2)
  assert.deepEqual(await bytes(next.editor, a), originalA)
  assert.deepEqual(await bytes(next.editor, b), originalB)
  await next.editor.paintLayerPixels({ artworkId: a, revision: 2, ...paint })
  await next.editor.edit({ artworkId: b, revision: 2, operations: [mask] })
  const painted = await bytes(next.editor, a)
  const masked = await bytes(next.editor, b)
  assert.notDeepEqual(painted, originalA)
  assert.notDeepEqual(masked, originalB)
  await next.editor.undo(a, 3)
  assert.deepEqual(await bytes(next.editor, a), originalA)
  assert.deepEqual(await bytes(next.editor, b), masked)
  await next.editor.undo(b, 3)
  await next.editor.navigateEditorHistory(a, 4, 2)
  assert.deepEqual(await bytes(next.editor, a), painted)
  assert.deepEqual(await bytes(next.editor, b), originalB)
  await next.editor.navigateEditorHistory(b, 4, 2)
  assert.deepEqual(await bytes(next.editor, b), masked)
  assert.deepEqual(await bytes(next.editor, a), painted)
})

test('copy old poster and independent design, including retained layers, masks and paint, across deletion and restart', async t => {
  const { db, legacy, designs, editor, connect } = await setup(t)
  await db.createCanvas('other', '素材库')
  await db.saveArtworks([picture('logo', 'green', 'other'), picture('scene', 'blue', 'other')])
  await legacy.open(artworkId)
  await legacy.edit({ artworkId, revision: 1, operations: [
    { op: 'set_size', width: 170, height: 160 },
    { op: 'set_background', background: { type: 'image', artworkId: 'scene' } },
    { op: 'add_image', layerId: 'logo', artworkId: 'logo' }, mask
  ] })
  await legacy.paintLayerPixels({ artworkId, revision: 2, ...paint })
  await legacy.paintLayerPixels({ artworkId, revision: 3, ...paint, layerId: 'image:logo' })
  const before = await bytes(legacy, artworkId)
  await db.deleteCanvas('other')
  const { designId: a } = await designs.duplicate({ artworkId, revision: 4, name: 'A' })
  assert.equal(editor.getEditorHistory(a).entries.length, 1)
  assert.equal(legacy.getEditorHistory(artworkId).entries.length, 4)
  assert.deepEqual(await bytes(editor, a), before)
  await db.deleteArtwork(artworkId)
  assert.equal(db.getPoster(artworkId), undefined)
  const { designId: b } = await designs.duplicate({ designId: a, revision: 1, name: 'B' })
  await designs.delete(a, 1)
  db.close()
  const next = await connect()
  assert.deepEqual(next.designs.list(canvasId).map(item => item.designId), [b])
  assert.deepEqual(await bytes(next.editor, b), before)
  assert.ok((await next.editor.previewSubjectSource(b)).length)
  await next.editor.previewLayerMask(b, 'subject', 1)
  await next.editor.inspectLayerPixels({ artworkId: b, revision: 1, layerId: 'subject' })
  await next.editor.edit({ artworkId: b, revision: 1, operations: [
    { op: 'remove_image', layerId: 'logo' }, { op: 'set_mask', mask: { type: 'polygon',
      points: [{ x: .1, y: .1 }, { x: .9, y: .1 }, { x: .5, y: .95 }] } }
  ] })
  await next.editor.undo(b, 2)
  assert.deepEqual(await bytes(next.editor, b), before)
  assert.equal(next.db.listCanvases(false)[0].designCount, 1)
  assert.equal(next.db.listCanvases(false)[0].artworkCount, 0)
  await assert.rejects(next.db.deleteCanvas(canvasId), /独立设计稿/)
  assert.deepEqual(await bytes(next.editor, b), before)
  await next.db.deleteCanvas(canvasId, 1)
  assert.equal(next.designs.list(canvasId).length, 0)
  const sql = (next.db as unknown as { db: Database }).db
  for (const table of ['poster_source_refs', 'poster_retained_sources', 'design_pixel_tiles']) {
    assert.equal(sql.rows('SELECT COUNT(*) FROM ' + table)[0][0], 0)
  }
})

test('stale edits, deletes, copies and save failures cannot partially change independent designs', async t => {
  const { db, editor, designs } = await setup(t)
  const { designId } = await designs.create({ artworkId, name: '样稿' })
  const edits = await Promise.allSettled(['#444444', '#888888'].map(color =>
    editor.edit({ artworkId: designId, revision: 1, operations: [background(color)] })))
  assert.equal(edits.filter(item => item.status === 'fulfilled').length, 1)
  await assert.rejects(designs.duplicate({ designId, revision: 1, name: '过期' }), /更新/)
  await assert.rejects(designs.delete(designId, 1), /更新/)
  await assert.rejects(editor.navigateEditorHistory(designId, 1, 0), /更新/)
  await assert.rejects(designs.create({ artworkId, versionId: 'missing', name: '失败' }), /删除/)
  const before = editor.get(designId)
  const sql = (db as unknown as { db: Database }).db
  sql.exec("CREATE TRIGGER fail_save BEFORE INSERT ON design_pixel_tiles BEGIN SELECT RAISE(ABORT,'no space'); END")
  await assert.rejects(editor.paintLayerPixels({ artworkId: designId, revision: 2, ...paint }), /no space/)
  assert.deepEqual(editor.get(designId), before)
  assert.equal(designs.list(canvasId).length, 1)
  assert.equal(editor.getEditorHistory(designId).revision, 2)
})

test('keeping the default poster at delete time is atomic and pins superseded pixels', async t => {
  const { db, legacy, editor, designs } = await setup(t)
  const edit = (versionId: string, revision: number, color: string) => db.commitCurrentEdit({
    artworkId, versionId, expectedRevision: revision, mime: 'image/png', label: '调色',
    bytes: Buffer.from(picture('p', color).src.split(',')[1], 'base64')
  })
  const first = await edit('original-subject', db.getEditorHistory(artworkId).revision, 'purple')
  await legacy.open(artworkId, first.version.id)
  await legacy.paintLayerPixels({ artworkId, revision: 1, ...paint })
  const before = await bytes(legacy, artworkId)
  await edit(first.version.id, db.getEditorHistory(artworkId).revision, 'yellow')
  await assert.rejects(db.deleteArtwork(artworkId, { revision: null, keep: false }), /已变化/)
  await assert.rejects(db.deleteArtwork(artworkId, { revision: 1, keep: true }), /已变化/)
  assert.ok(db.getArtworkReference(artworkId))
  assert.equal(designs.list(canvasId).length, 0)
  await db.deleteArtwork(artworkId, { revision: 2, keep: true })
  const [design] = designs.list(canvasId)
  assert.equal(design.sourceVersionId, first.version.id)
  assert.deepEqual(await bytes(editor, design.designId), before)
  assert.equal(db.getArtworkReference(artworkId), undefined)
})

test('upgrade preserves a readable pre-design SQLite backup exactly once', async t => {
  const { root, open } = await testDatabase(t)
  const sql = new Database(join(root, 'studio.db'))
  sql.exec("CREATE TABLE canvases(id TEXT PRIMARY KEY, name TEXT, created_at INTEGER, updated_at INTEGER); INSERT INTO canvases VALUES('x','旧库',1,2)")
  sql.exec('CREATE TABLE artworks(id TEXT PRIMARY KEY, mime_type TEXT, image_data BLOB, prompt TEXT, created_at INTEGER, canvas_x REAL, canvas_y REAL, canvas_width REAL)')
  sql.close()
  const db = await open()
  db.close()
  const reopened = await open()
  assert.equal(reopened.listCanvases()[0].name, '旧库')
  const backups = (await readdir(root)).filter(file => file.includes('.before-designs-'))
  assert.equal(backups.length, 1)
  const original = new Database(join(root, backups[0], 'original.db'), { readOnly: true })
  try {
    assert.equal(original.rows('PRAGMA integrity_check')[0][0], 'ok')
    assert.equal(original.rows('SELECT name FROM canvases')[0][0], '旧库')
    assert.equal(original.get("SELECT 1 FROM sqlite_master WHERE name = 'designs'"), undefined)
  } finally { original.close() }
})
