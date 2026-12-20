import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import type { Database } from '../electron/sqlite'
import { testDatabase } from './test-database'
import { PosterService } from '../electron/poster-service'
import { posterSourceVersionIds } from '../electron/poster-sources'

function artwork(id: string, color: string, canvasId = 'default-canvas') {
  const canvas = createCanvas(96, 64)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  return { id, canvasId, src: canvas.toDataURL('image/png'), prompt: id, createdAt: 1, x: 0, y: 0, width: 320 }
}

async function setup(t: TestContext) {
  const { root, open: openDatabase } = await testDatabase(t)
  const open = async () => {
    const db = await openDatabase()
    const service = new PosterService(db, root, () => {})
    const sql = (db as unknown as { db: Database }).db
    return { db, service, sql }
  }
  const initial = await open()
  await initial.db.saveArtworks([artwork('A', 'blue'), artwork('B', 'red'), artwork('C', 'green')])
  await initial.service.open('A')
  return { ...initial, open }
}

const addImage = { op: 'add_image', layerId: 'overlay', artworkId: 'B' }
const useBackground = { op: 'set_background', background: { type: 'image', artworkId: 'B' } }
const stroke = { radius: 0.1, points: [{ x: 0.5, y: 0.5 }] }

async function exported(service: PosterService, artworkId = 'A') {
  const { path } = await service.export(artworkId, { size: 'current', format: 'png' })
  return readFile(path)
}

test('deleting a source preserves the exact pinned versions, layer pixels and masks after restart', async t => {
  const { db, service, open, sql } = await setup(t)
  const second = artwork('alternate', 'yellow')
  await db.saveArtworkVersion({ ...second, artworkId: 'B' })
  const poster = await service.edit({ artworkId: 'A', revision: 1, operations: [
    { op: 'set_size', width: 240, height: 160 }, useBackground,
    { ...addImage, versionId: second.id },
    { op: 'paint_layer_mask', layerId: 'image:overlay', stroke: { ...stroke, mode: 'hide' } }
  ] })
  const painted = await service.paintLayerPixels({ artworkId: 'A', revision: poster.revision,
    layerId: 'image:overlay', stroke: { ...stroke, type: 'brush', color: '#0088ee', opacity: 1 } })
  const before = await exported(service)
  const preview = await service.preview('A')
  const mask = await service.previewLayerMask('A', 'image:overlay', painted.revision)
  assert.deepEqual(posterSourceVersionIds(sql), new Set(['original-A', 'original-B', 'alternate']))
  assert.deepEqual(posterSourceVersionIds(sql, 'B'), new Set(['original-B', 'alternate']))
  await db.deleteArtwork('B')
  assert.deepEqual(await exported(service), before)
  const reopened = await open()
  assert.deepEqual(await exported(reopened.service), before)
  assert.deepEqual(await reopened.service.preview('A'), preview)
  assert.deepEqual(await reopened.service.previewLayerMask('A', 'image:overlay', painted.revision), mask)
  assert.equal(reopened.db.getArtworkSource('B', second.id), undefined)
  assert.equal(reopened.db.getPosterLayerBytes('C', 'B', second.id), undefined)
  await assert.rejects(reopened.service.previewSource('B', second.id), /找不到/)
  const edited = await reopened.service.edit({ artworkId: 'A', revision: painted.revision, operations: [
    { op: 'set_background', background: painted.background },
    { op: 'paint_layer_mask', layerId: 'image:overlay', stroke: { ...stroke, mode: 'restore' } },
    { op: 'set_layer_mask', layerId: 'background', base: { type: 'reveal' } }
  ] })
  await reopened.service.paintLayerPixels({ artworkId: 'A', revision: edited.revision,
    layerId: 'background', stroke: { ...stroke, type: 'eraser', opacity: 1 } })
  assert.notDeepEqual(await exported(reopened.service), before)
})

test('deleting a canvas retains shared history-only sources until the last reference is gone', async t => {
  const { db, service, open } = await setup(t)
  await db.createCanvas('other', '素材')
  await db.saveArtworks([artwork('D', 'purple', 'other'), artwork('E', 'black', 'other')])
  await service.open('C')
  await service.open('E')
  for (const artworkId of ['A', 'C', 'E']) {
    await service.edit({ artworkId, revision: 1, operations: [{ ...addImage, artworkId: 'D' }] })
  }
  const before = await exported(service)
  await service.undo('A', 2)
  await db.deleteCanvas('other')
  const reopened = await open()
  const count = () => reopened.sql.rows('SELECT COUNT(*) FROM poster_retained_sources')[0][0]
  assert.equal(count(), 1)
  assert.equal(reopened.db.getPoster('E'), undefined)
  await reopened.db.deleteArtwork('C')
  assert.equal(count(), 1)
  const history = reopened.service.getEditorHistory('A')
  await reopened.service.navigateEditorHistory('A', history.revision, history.cursor + 1)
  assert.deepEqual(await exported(reopened.service), before)
  const reverted = await reopened.service.undo('A', reopened.service.get('A').revision)
  await reopened.service.edit({ artworkId: 'A', revision: reverted.revision, operations: [{ op: 'set_subject', subject: { x: 5 } }] })
  assert.equal(count(), 0)
})

test('upgrading an old database indexes legacy backgrounds and historical layers before deletion', async t => {
  const { db, service, sql, open } = await setup(t)
  await service.edit({ artworkId: 'A', revision: 1, operations: [addImage] })
  const old = db.getPoster('A')!.content
  const current = { ...old, imageLayers: [], layerOrder: ['subject'], background: { type: 'image', artworkId: 'C' } }
  sql.exec(`DROP TABLE poster_source_refs; DROP TABLE poster_retained_sources; DELETE FROM editor_histories;
    ALTER TABLE artwork_versions DROP COLUMN superseded;
    ALTER TABLE artwork_versions DROP COLUMN adjustment_json;`)
  sql.run('UPDATE posters SET history_json = ?, content_json = ?', [JSON.stringify([old]), JSON.stringify(current)])
  db.close()
  const upgraded = await open()
  const before = await exported(upgraded.service)
  await upgraded.db.deleteArtwork('C')
  await upgraded.db.deleteArtwork('B')
  assert.deepEqual(await exported(upgraded.service), before)
  await upgraded.service.undo('A', 2)
  assert.ok((await upgraded.service.preview('A')).imageBounds['image:overlay'])
})

test('a poster keeps the exact autosaved pixels even after branching the source history and deleting it', async t => {
  const { db, service, open } = await setup(t)
  const save = (color: string) => db.commitCurrentEdit({
    artworkId: 'B', versionId: 'original-B', expectedRevision: db.getEditorHistory('B').revision, label: '调色',
    bytes: Buffer.from(artwork('color', color).src.split(',')[1], 'base64'), mime: 'image/png'
  })
  const first = await save('purple')
  await service.edit({ artworkId: 'A', revision: 1, operations: [addImage, useBackground] })
  const before = await exported(service)
  await service.navigateEditorHistory('B', first.history.revision, 0)
  await save('yellow')
  assert.equal(db.listArtworkVersions('B').length, 1)
  assert.deepEqual(await exported(service), before)
  await db.deleteArtwork('B')
  assert.deepEqual(await exported((await open()).service), before)
})

test('a concurrent delete rolls back stale edits and a preexisting missing layer blocks export', async t => {
  const { db, service, sql } = await setup(t)
  const stale = db.getPoster('A')!
  stale.content.background = { type: 'image', artworkId: 'C', versionId: 'original-C' }
  await db.deleteArtwork('C')
  await assert.rejects(db.savePoster({ ...stale, revision: 2 }, 1), /已删除/)
  assert.equal(service.get('A').revision, 1)
  assert.equal(service.get('A').background.type, 'transparent')
  await service.edit({ artworkId: 'A', revision: 1, operations: [addImage] })
  sql.run("DELETE FROM artwork_versions WHERE artwork_id = 'B'")
  await assert.rejects(exported(service), /海报缺少图层「B」/)
  await service.edit({ artworkId: 'A', revision: 2, operations: [{ op: 'remove_image', layerId: 'overlay' }] })
  assert.ok((await exported(service)).length)
})
