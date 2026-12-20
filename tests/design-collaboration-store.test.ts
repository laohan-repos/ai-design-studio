import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import { PosterService } from '../electron/poster-service'
import { Database } from '../electron/sqlite'
import type { NewCandidate } from '../electron/design-collaboration'
import type { StoredEditorHistory } from '../electron/editor-history'
import { testDatabase } from './test-database'

async function setup(t: TestContext) {
  const { open, root } = await testDatabase(t)
  const db = await open()
  const canvasId = 'default-canvas'
  const canvas = createCanvas(80, 80)
  const ctx = canvas.getContext('2d')
  await db.saveArtworks(['product', 'logo'].map((id, index) => {
    ctx.fillStyle = index ? 'blue' : 'red'
    ctx.fillRect(0, 0, 80, 80)
    return { id, canvasId, src: canvas.toDataURL('image/png'), prompt: id, x: index * 340, y: 0, width: 320, createdAt: 1 }
  }))
  const { designs } = db
  const { designId } = await designs.create({ artworkId: 'product', name: 'A' })
  const editor = new PosterService(designs, root, () => {})
  const sql = (db as unknown as { db: Database }).db
  return { db, sql, editor, designs, root, open, designId, canvasId }
}

test('design journal records actual layer footprints and actors, including revisions reached by history navigation', async t => {
  const { db, designs, editor, open, designId: id } = await setup(t)
  const edit = { artworkId: id, revision: 1, operations: [{ op: 'set_subject', subject: { x: 11 } }] }
  await designs.requests.write('edit_design', { requestId: 'move' }, () => editor.edit(edit))
  await editor.edit({ artworkId: id, revision: 2, operations: [
    { op: 'set_shadow', shadow: { visible: true } }, { op: 'set_background', background: { type: 'solid', color: '#ffeeaa' } }
  ] })
  assert.deepEqual(designs.changesSince(id, 3), [])
  assert.deepEqual(designs.changesSince(id, 4), ['*'])
  assert.deepEqual(designs.changesSince(id, 1).sort(), ['background', 'shadow', 'subject'])
  await editor.undo(id, 3)
  await editor.navigateEditorHistory(id, 4, 2)
  db.close()
  const next = (await open()).designs
  assert.deepEqual(next.getEditorHistory(id).entries.map(step => step.actor), ['user', 'ai', 'user'])
  assert.deepEqual(next.changesSince(id, 2), ['*'])
  assert.deepEqual(next.contentAtRevision(id, 4), next.contentAtRevision(id, 2))
  assert.equal(next.contentAtRevision(id, 4)?.subject.x, 11)
  assert.equal(next.contentAtRevision(id, 4)?.shadow.visible, false)
  await next.navigateEditorHistory(id, 5, 0)
  assert.deepEqual(next.contentAtRevision(id, 5), next.contentAtRevision(id, 3))
  const saved = next.getPoster(id)!
  await next.savePoster({ ...saved, revision: 7, content: { ...saved.content, shadow: { ...saved.content.shadow, opacity: .4 } } },
    6, { label: '阴影', kind: 'layers' })
  assert.deepEqual(next.changesSince(id, 6), ['shadow'])
  assert.deepEqual(next.changesSince(id, 5), ['*'])
  assert.equal(next.contentAtRevision(id, 4), undefined)
  assert.equal(next.contentAtRevision(id, 2), undefined)
})

test('mask edits stay local even beyond the undo limit, while reordering and resizing protect the whole design', async t => {
  const { db, editor, designs, open, root, designId: id } = await setup(t)
  await editor.edit({ artworkId: id, revision: 1, operations: [{ op: 'add_image', artworkId: 'logo', layerId: 'logo' }] })
  await editor.edit({ artworkId: id, revision: 2, operations: [{ op: 'set_layer_mask', layerId: 'image:logo', base: { type: 'reveal' } }] })
  await editor.edit({ artworkId: id, revision: 3, operations: [{ op: 'paint_layer_mask', layerId: 'image:logo',
    stroke: { mode: 'hide', radius: .05, points: [{ x: .3, y: .2 }] } }] })
  assert.deepEqual(designs.changesSince(id, 3), ['image:logo'])
  for (let revision = 4; revision < 65; revision++) {
    await editor.edit({ artworkId: id, revision, operations: [{ op: 'set_subject', subject: { x: revision } }] })
  }
  db.close()
  const next = (await open()).designs
  assert.equal(next.contentAtRevision(id, 2), undefined)
  assert.deepEqual(next.changesSince(id, 2).sort(), ['image:logo', 'subject'])
  assert.deepEqual(next.changesSince(id, 4), ['subject'])
  const current = new PosterService(next, root, () => {})
  await current.edit({ artworkId: id, revision: 65, operations: [{ op: 'reorder_layers', order: ['image:logo', 'subject'] }] })
  assert.deepEqual(next.changesSince(id, 65), ['*'])
  await current.edit({ artworkId: id, revision: 66, operations: [{ op: 'set_size', width: 900, height: 900 }] })
  assert.deepEqual(next.changesSince(id, 66), ['*'])
})

test('a stale desktop edit can replace an AI-only layer atomically, preserving the previous version and unrelated edits', async t => {
  const { sql, editor, designs, designId } = await setup(t)
  const ai = (revision: number) => designs.requests.write('edit_design', { requestId: 'move' + revision },
    () => editor.edit({ artworkId: designId, revision, operations: [{ op: 'set_subject', subject: { x: revision } }] }))
  await ai(1)
  await editor.edit({ artworkId: designId, revision: 2, operations: [{ op: 'set_shadow', shadow: { visible: true } }] })
  const layerIds = ['subject']
  const previous = designs.getPoster(designId)!.content
  const content = { ...previous, subject: { ...previous.subject, x: 22 } }
  const input = { designId, baseRevision: 1, revision: 3, content, layerIds, label: '手动调整' }
  assert.equal(designs.canPreferUser(designId, 1, layerIds), true)
  assert.equal(designs.canPreferUser(designId, 1, ['subject', 'shadow']), false)
  assert.equal(designs.canPreferUser(designId, 2, layerIds), false)
  await assert.rejects(designs.preferUser({ ...input, revision: 2 }), /更新/)
  await assert.rejects(designs.preferUser({ ...input, content: { ...content, width: content.width + 1 } }), /更新/)
  await assert.rejects(designs.preferUser({ ...input, content: {
    ...content, shadow: { ...content.shadow, visible: false }
  } }), /更新/)
  sql.exec("CREATE TRIGGER fail_change BEFORE INSERT ON design_changes BEGIN SELECT RAISE(ABORT, 'write failed'); END")
  await assert.rejects(designs.preferUser(input), /write failed/)
  sql.exec('DROP TRIGGER fail_change')
  assert.deepEqual(designs.listCandidates(designId), [])
  assert.deepEqual(designs.getPoster(designId)?.content, previous)
  const candidate = await designs.preferUser(input)
  assert.deepEqual(designs.getCandidate(designId, candidate.candidateId), { ...candidate, content: previous, operations: [] })
  assert.deepEqual(designs.getEditorHistory(designId).entries.map(step => step.actor), ['user', 'ai', 'user', 'user'])
  assert.equal(designs.getPoster(designId)?.content.subject.x, 22)
  assert.equal(designs.getPoster(designId)?.content.shadow.visible, true)
  await ai(4)
  assert.equal(designs.canPreferUser(designId, 1, layerIds), false)
  assert.equal(designs.canPreferUser(designId, 4, layerIds), true)
  await assert.rejects(designs.preferUser({ ...input, revision: 5 }), /更新/)
  await editor.undo(designId, 5)
  assert.equal(designs.getPoster(designId)?.content.subject.x, 22)
  await editor.undo(designId, 6)
  assert.deepEqual(designs.getPoster(designId)?.content, previous)
  await ai(7)
  assert.equal(designs.canPreferUser(designId, 4, layerIds), false)
})

test('a blocked commit and its fallback candidate share one retry receipt and only explicit acceptance changes history', async t => {
  const { db, sql, designs, editor, open, designId } = await setup(t)
  const before = designs.getPoster(designId)!
  const content = { ...before.content, subject: { ...before.content.subject, x: 7 } }
  const ai: NewCandidate = { designId, baseRevision: 1, revision: 1, content, label: '移动主体',
    operations: [{ op: 'set_subject', subject: { x: 7 } }], layerIds: ['subject'] }
  const req = { requestId: 'takeover' }
  const receipt = await designs.requests.write('edit_design', req, async () => {
    await assert.rejects(editor.edit({ artworkId: designId, revision: 1, operations: ai.operations }), /busy/)
    return designs.saveCandidate(ai)
  }, () => { throw new Error('busy') })
  const [candidate] = designs.listCandidates(designId)
  assert.deepEqual(receipt.candidate, candidate)
  assert.deepEqual(designs.getPoster(designId), before)
  assert.equal(designs.getEditorHistory(designId).entries.length, 1)
  const { candidateId } = candidate
  const b = await designs.create({ artworkId: 'product', name: 'B' })
  await assert.rejects(designs.copyCandidate(b.designId, candidateId, 'wrong', 1), /找不到/)
  await editor.edit({ artworkId: designId, revision: 1, operations: [{ op: 'set_subject', subject: { x: 9 } }] })
  await assert.rejects(designs.applyCandidate(designId, candidateId, 1, content), /更新/)
  await assert.rejects(designs.discardCandidate(designId, candidateId, 1), /更新/)
  await assert.rejects(designs.copyCandidate(designId, candidateId, 'stale', 1), /更新/)
  sql.exec("CREATE TRIGGER fail_change BEFORE INSERT ON design_changes BEGIN SELECT RAISE(ABORT, 'write failed'); END")
  await assert.rejects(designs.applyCandidate(designId, candidateId, 2, content), /write failed/)
  sql.exec('DROP TRIGGER fail_change')
  assert.equal(designs.getPoster(designId)?.content.subject.x, 9)
  db.close()
  const next = (await open()).designs
  assert.deepEqual(await next.requests.write('edit_design', req, async () => assert.fail('duplicate action')), receipt)
  assert.deepEqual(next.getCandidate(designId, candidateId), { ...candidate, operations: ai.operations, content })
  await next.applyCandidate(designId, candidateId, 2, content)
  assert.deepEqual(next.listCandidates(designId), [])
  assert.deepEqual(next.getEditorHistory(designId).entries.map(entry => entry.actor), ['user', 'user', 'ai'])
  assert.equal(next.canPreferUser(designId, 2, ['subject']), false)
  assert.equal(next.getPoster(designId)?.content.subject.x, 7)
  await next.navigateEditorHistory(designId, 3, 1)
  assert.equal(next.getPoster(designId)?.content.subject.x, 9)
  assert.deepEqual(await next.requests.write('edit_design', req, async () => assert.fail('recreated')), receipt)
  assert.deepEqual(next.listCandidates(designId), [])
})

test('a candidate pins source versions and paint after the originating branch is discarded, until copied or dismissed', async t => {
  const { db, editor, designs, open, root, designId: id, canvasId } = await setup(t)
  await editor.edit({ artworkId: id, revision: 1, operations: [{ op: 'add_image', artworkId: 'logo', layerId: 'logo' }] })
  await editor.paintLayerPixels({ artworkId: id, layerId: 'image:logo', revision: 2,
    stroke: { type: 'brush', opacity: 1, color: '#eeee00', radius: .08, points: [{ x: .35, y: .32 }] } })
  const content = designs.getPoster(id)!.content
  assert.deepEqual(designs.changesSince(id, 2), ['image:logo'])
  const preview = await editor.thumbnail(id, 3)
  const input: NewCandidate = { designId: id, baseRevision: 2, revision: 3, content,
    operations: [{ op: 'add_image', artworkId: 'logo', layerId: 'logo' }], layerIds: ['image:logo'], label: '备选' }
  const a = await designs.saveCandidate(input)
  const b = await designs.saveCandidate(input)
  await editor.navigateEditorHistory(id, 3, 0)
  await editor.edit({ artworkId: id, revision: 4, operations: [{ op: 'set_subject', subject: { x: 44 } }] })
  await db.deleteArtwork('logo')
  await db.deleteArtwork('product')
  db.close()
  const next = await open()
  assert.deepEqual(next.designs.listCandidates(id), [b, a])
  const copy = await next.designs.copyCandidate(id, a.candidateId, '保存为独立稿', 5)
  assert.equal(next.designs.getEditorHistory(copy.designId).entries[0].actor, 'ai')
  assert.ok(next.designs.getPosterLayerBytes(id, 'logo', 'original-logo'))
  await next.designs.discardCandidate(id, b.candidateId, 5)
  assert.equal(next.designs.getPosterLayerBytes(id, 'logo', 'original-logo'), undefined)
  assert.equal(next.designs.getPoster(id)?.content.subject.x, 44)
  assert.equal(await new PosterService(next.designs, root, () => {}).thumbnail(copy.designId, 1), preview)
  await next.deleteCanvas(canvasId, 2)
  const sql = (next as unknown as { db: Database }).db
  for (const table of ['design_candidates', 'design_changes', 'poster_retained_sources', 'design_pixel_tiles']) {
    assert.equal(sql.rows('SELECT COUNT(*) FROM ' + table)[0][0], 0)
  }
})

test('M2 upgrade backs up the source database once and does not guess revisions or authors of prior steps', async t => {
  const { db, sql, editor, open, root, designId: id } = await setup(t)
  await editor.edit({ artworkId: id, revision: 1, operations: [{ op: 'set_subject', subject: { x: 7 } }] })
  const state: StoredEditorHistory = JSON.parse(String(sql.get('SELECT state_json FROM designs WHERE id = ?', [id])!.state_json))
  for (const { entry } of state.steps) { delete entry.revision; delete entry.actor }
  sql.run('UPDATE designs SET state_json = ? WHERE id = ?', [JSON.stringify(state), id])
  sql.exec('DROP TABLE design_candidates; DROP TABLE design_changes; PRAGMA user_version = 2')
  db.close()
  const next = await open()
  assert.equal(next.designs.contentAtRevision(id, 2)?.subject.x, 7)
  assert.equal(next.designs.contentAtRevision(id, 1), undefined)
  assert.deepEqual(next.designs.changesSince(id, 1), ['*'])
  await new PosterService(next.designs, root, () => {}).edit({ artworkId: id, revision: 2,
    operations: [{ op: 'set_shadow', shadow: { visible: true } }] })
  next.close()
  const reopened = (await open()).designs
  assert.equal(reopened.contentAtRevision(id, 2)?.subject.x, 7)
  assert.deepEqual(reopened.getEditorHistory(id).entries.map(step => step.actor), [undefined, undefined, 'user'])
  assert.deepEqual(reopened.changesSince(id, 1), ['*'])
  assert.deepEqual(reopened.changesSince(id, 2), ['shadow'])
  const backups = (await readdir(root)).filter(file => file.includes('.before-design-collaboration-'))
  assert.equal(backups.length, 1)
  const backup = new Database(join(root, backups[0], 'original.db'), { readOnly: true })
  try {
    assert.equal(backup.rows('PRAGMA integrity_check')[0][0], 'ok')
    assert.equal(backup.rows('PRAGMA user_version')[0][0], 2)
    assert.equal(backup.get("SELECT 1 FROM sqlite_master WHERE name = 'design_changes'"), undefined)
  } finally { backup.close() }
})
