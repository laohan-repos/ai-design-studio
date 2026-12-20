import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Database } from '../electron/sqlite'
import { PosterService } from '../electron/poster-service'
import { describeEditorContext } from '../electron/editor-context'
import { artworkGroupChangeInput } from '../src/lib/canvas-groups'
import { designCaptionHeight } from '../src/lib/canvas-viewport'
import type { CanvasItemMove } from '../src/lib/design'
import { testDatabase } from './test-database'

const canvasId = 'default-canvas'
const artworkId = 'product'
const image = { id: artworkId, canvasId, src: 'data:image/png;base64,AQ==', prompt: '', createdAt: 1, width: 320, x: 0, y: 0 }

async function setup(t: TestContext) {
  const { root, open } = await testDatabase(t)
  const db = await open()
  await db.saveArtworks([image])
  const { designs } = db
  return { root, db, open, designs, editor: new PosterService(designs, root, () => {}) }
}

test('editor context disambiguates mixed cards, stale and cross-canvas selections and a manually held design', async t => {
  const { db, designs } = await setup(t)
  const empty = { canvasId, selectedArtworkIds: [] }
  assert.equal(describeEditorContext(db, empty).target?.artworkId, artworkId)
  const a = await designs.create({ canvasId, artworkId, name: 'A' })
  const b = await designs.create({ canvasId, artworkId, name: 'B' })
  assert.equal(describeEditorContext(db, empty).target, null)
  const mixed = describeEditorContext(db, { canvasId, selectedArtworkIds: [artworkId], selectedDesignIds: [a.designId] })
  assert.equal(mixed.target, null)
  assert.equal(mixed.designTarget, null)
  assert.equal(mixed.selectedArtworks.length, 1)
  assert.equal(mixed.selectedDesigns[0].designId, a.designId)
  const both = describeEditorContext(db, { ...empty, selectedDesignIds: [b.designId, a.designId, b.designId] })
  assert.deepEqual(both.selectedDesigns.map(item => item.designId), [b.designId, a.designId])
  assert.equal(both.designTarget, null)
  const editing = { ...empty, editingDesignId: b.designId, designBusy: true, activeLayerId: 'subject' }
  const context = describeEditorContext(db, { ...editing, selectedDesignIds: [a.designId], selectedArtworkIds: [artworkId] })
  assert.equal(context.designTarget?.designId, b.designId)
  assert.equal(context.designTarget?.activeLayerId, 'subject')
  assert.equal(context.designTarget?.busy, true)
  assert.equal(context.target, null)
  await db.createCanvas('other', '其他画布')
  assert.equal(describeEditorContext(db, { ...editing, canvasId: 'other' }).designTarget, null)
  await designs.delete(b.designId, 1)
  const deleted = describeEditorContext(db, editing)
  assert.equal(deleted.designTarget, null)
  assert.equal(deleted.target, null)
  assert.equal(deleted.editingDesignId, undefined)
})

test('placement follows the moved source, avoids occupied slots and honors explicit positions', async t => {
  const { db, designs, editor } = await setup(t)
  await db.moveArtwork(artworkId, 120, -40)
  await db.saveArtworks([{ ...image, id: 'logo', x: 480, y: -40 }])
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(name => designs.create({ canvasId, artworkId, name })))
  assert.equal(a.y, -40)
  assert.ok(a.x >= 480 + image.width)
  assert.equal(b.y, a.y)
  assert.ok(b.x >= a.x + a.width)
  assert.ok(c.y >= b.y + b.height + designCaptionHeight)
  const d = await designs.duplicate({ designId: b.designId, revision: 1, name: 'D', x: -1200.5, y: 300 })
  assert.equal(d.x, -1200.5)
  assert.equal(d.y, 300)
  await assert.rejects(designs.create({ canvasId: 'other', artworkId, name: 'wrong canvas' }), /画布/)
  await assert.rejects(designs.create({ artworkId, x: 1, name: 'missing y' }), /坐标/)
  assert.equal(designs.count(canvasId), 4)
  await editor.edit({ artworkId: a.designId, revision: 1, operations: [{ op: 'set_size', width: 800, height: 1200 }] })
  const vertical = designs.summary(a.designId)
  assert.equal(vertical.height, vertical.width * 1.5)
  await editor.undo(a.designId, 2)
  assert.equal(designs.summary(a.designId).height, a.height)
})

test('mixed movement and grouping commit together per gesture and never edit the design history', async t => {
  const { db, open, designs } = await setup(t)
  const { designId } = await designs.create({ artworkId, name: 'A' })
  const history = designs.getEditorHistory(designId)
  const moves: CanvasItemMove[] = [
    { kind: 'artwork', id: artworkId, x: -15, y: 50 },
    { kind: 'design', id: designId, x: 380.5, y: 50 },
  ]
  await db.moveCanvasItems(canvasId, moves)
  const { groupId } = await db.changeArtworkGroups({ type: 'create', canvasId, name: '夏季' })
  const input = { type: 'assign' as const, canvasId, groupId: groupId!, artworkIds: [artworkId], designIds: [designId] }
  const { groups } = await db.changeArtworkGroups(input)
  assert.equal(groups[0].artworkCount, 1)
  assert.equal(groups[0].designCount, 1)
  const b = await designs.duplicate({ designId, revision: 1, name: 'B' })
  assert.equal(b.groupId, groupId)
  assert.equal(designs.count(canvasId, groupId), 2)
  assert.equal(designs.list(canvasId, 1, 1, groupId)[0].designId, designId)
  const justDesigns = artworkGroupChangeInput.parse({ type: 'assign', canvasId, groupId: null, designIds: [b.designId] })
  assert.equal((await db.changeArtworkGroups(justDesigns)).ungroupedDesignCount, 1)
  assert.equal(designs.count(canvasId, null), 1)
  assert.equal(designs.list(canvasId, 1, 0, null)[0].designId, b.designId)
  db.close()

  const next = await open()
  const [source] = next.listArtworkMetadata(canvasId, 1, 0)
  const card = next.designs.summary(designId)
  assert.equal(card.x, moves[1].x)
  assert.equal(card.y, moves[1].y)
  assert.equal(source.x, moves[0].x)
  assert.equal(source.y, moves[0].y)
  assert.equal(card.groupId, groupId)
  assert.equal(source.groupId, groupId)
  assert.equal(next.designs.summary(b.designId).groupId, null)
  const removed = await next.changeArtworkGroups({ type: 'delete', canvasId, groupId: groupId! })
  assert.deepEqual(removed.assignment, { artworkIds: [artworkId], designIds: [designId], groupId: null })
  assert.equal(next.designs.summary(designId).groupId, null)
  assert.equal(removed.ungroupedDesignCount, 2)
  assert.deepEqual(next.designs.getEditorHistory(designId), history)
})

test('invalid or cross-canvas cards roll back the entire mixed drag and group assignment', async t => {
  const { db, designs } = await setup(t)
  const { designId } = await designs.create({ artworkId, name: 'A' })
  await db.createCanvas('other', 'other')
  await db.saveArtworks([{ ...image, id: 'outside', canvasId: 'other' }])
  const other = await designs.create({ artworkId: 'outside', name: 'B' })
  const move: CanvasItemMove = { kind: 'artwork', id: artworkId, x: 20, y: 40 }
  const card: CanvasItemMove = { kind: 'design', id: designId, x: 360, y: 40 }
  for (const invalid of [move, { ...card, id: other.designId }, { ...card, x: Infinity }, { ...card, id: 'missing' },
    { ...card, kind: 'artwork' as const }]) {
    await assert.rejects(db.moveCanvasItems(canvasId, [move, invalid]))
    assert.equal(db.listArtworkMetadata(canvasId, 1, 0)[0].x, image.x)
  }
  const { groupId } = await db.changeArtworkGroups({ type: 'create', canvasId, name: 'Test' })
  await assert.rejects(db.changeArtworkGroups({ type: 'assign', canvasId, groupId: groupId!,
    artworkIds: [artworkId], designIds: [designId, other.designId] }), /指定画布/)
  assert.equal(db.getArtworkReference(artworkId)?.groupId, null)
  assert.equal(designs.summary(designId).groupId, null)
  assert.equal(designs.summary(other.designId).groupId, null)
})

test('M1 upgrade places old designs once, including deleted subjects, and preserves history and a readable backup', async t => {
  const { db, designs, editor, root, open } = await setup(t)
  const { designId } = await designs.create({ artworkId, name: '横版' })
  await editor.edit({ artworkId: designId, revision: 1, operations: [{ op: 'set_size', width: 1600, height: 800 }] })
  const history = designs.getEditorHistory(designId)
  const sibling = await designs.create({ artworkId, name: '方版' })
  await db.deleteArtwork(artworkId)
  db.close()
  const old = new Database(join(root, 'studio.db'))
  old.exec('DROP TABLE design_cards; DROP TRIGGER clear_design_receipts; DROP TABLE design_requests; PRAGMA user_version = 1')
  old.close()

  const next = await open()
  const a = next.designs.summary(designId)
  const b = next.designs.summary(sibling.designId)
  assert.equal(a.height, a.width / 2)
  assert.ok(b.x >= a.x + a.width)
  assert.deepEqual(next.designs.getEditorHistory(designId), history)
  await next.moveCanvasItems(canvasId, [{ kind: 'design', id: designId, x: -313, y: 720 }])
  next.close()
  const reopened = await open()
  assert.equal(reopened.designs.summary(designId).x, -313)
  assert.deepEqual(reopened.designs.summary(sibling.designId), b)
  const backups = (await readdir(root)).filter(path => path.includes('.before-design-cards-'))
  assert.equal(backups.length, 1)
  const original = new Database(join(root, backups[0], 'original.db'), { readOnly: true })
  try {
    assert.equal(original.rows('PRAGMA integrity_check')[0][0], 'ok')
    assert.equal(original.rows('PRAGMA user_version')[0][0], 1)
    assert.equal(original.rows('SELECT COUNT(*) FROM designs')[0][0], 2)
    assert.equal(original.get("SELECT 1 FROM sqlite_master WHERE name = 'design_cards'"), undefined)
  } finally { original.close() }
})
