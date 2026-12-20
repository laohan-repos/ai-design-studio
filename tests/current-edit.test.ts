import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { testDatabase } from './test-database'
import { renderPhotoWork } from '../electron/photo-edit-render'
import { saveCurrentEdit } from '../electron/current-edit'
import { neutralAdjustments, type CurrentEdit, type CurrentEditRequest } from '../src/lib/current-edit'
import { EditAutosave } from '../src/lib/edit-autosave'
import type { Adjustments } from '../src/types'

const artworkId = 'photo'
const canvasId = 'default-canvas'
const v1 = 'original-photo'
const basic = (settings: Partial<Adjustments>): CurrentEdit => ({ type: 'adjust', settings: { ...neutralAdjustments, ...settings } })

async function setup(t: TestContext) {
  const { open } = await testDatabase(t)
  const db = await open()
  const image = createCanvas(48, 32)
  const c = image.getContext('2d')
  c.fillStyle = 'rgb(80,60,40)'
  c.fillRect(0, 0, image.width, image.height)
  c.clearRect(0, 0, 8, 8)
  const src = image.toDataURL('image/png')
  await db.saveArtworks([{ id: artworkId, canvasId, src, prompt: 'demo', x: 0, y: 0, createdAt: 1, width: 100 }])
  const request = (edit: CurrentEdit, versionId = db.getArtworkReference(artworkId)!.currentVersionId) =>
    ({ artworkId, versionId, expectedRevision: db.getEditorHistory(artworkId).revision, edit })
  const save = (edit: CurrentEdit, versionId?: string) => saveCurrentEdit(db, request(edit, versionId), renderPhotoWork)
  return { db, src, save, request, open }
}

test('repeated edits use original pixels, keep the same V1, and update the canvas and cover across restart', async t => {
  const { db, src, save, open } = await setup(t)
  await save(basic({ brightness: 125 }))
  const result = await save(basic({ brightness: 150, rotation: -90, flipY: true }))
  const reopened = await open()
  assert.deepEqual(reopened.listArtworkVersions(artworkId), [result.version])
  assert.equal(result.version.adjustment?.src, src)
  assert.equal(result.version.versionNumber, 1)
  assert.equal(result.version.adjustment?.settings.rotation, 270)
  assert.equal(reopened.listArtworks(canvasId)[0].src, result.version.src)
  assert.equal(reopened.listCanvases()[0].coverSrc, result.version.src)
  const image = await loadImage(reopened.getArtworkSource(artworkId)!.bytes)
  assert.deepEqual([image.width, image.height], [32, 48])
  const context = createCanvas(32, 48).getContext('2d')
  context.drawImage(image, 0, 0)
  assert.deepEqual([...context.getImageData(12, 12, 1, 1).data], [120, 90, 60, 255])
  assert.equal(context.getImageData(31, 47, 1, 1).data[3], 0)
  assert.equal((await save(basic({}))).version.src, src)
  assert.equal(db.listArtworkVersionMetadata(artworkId).length, 1)
})

test('grade recipe, rotation, application and inactive versions follow unified undo/redo', async t => {
  const { db, save, src, open } = await setup(t)
  const first = await save(basic({ rotation: 90 }))
  const sourceVersionId = first.version.id
  const grade = await save({ type: 'grade', sourceVersionId, operations: [{ type: 'grade', settings: { exposure: 1 } }] })
  assert.equal(JSON.parse(db.getArtworkEditRecipe(artworkId, grade.version.id)!).versionId, sourceVersionId)
  assert.notEqual(grade.version.src, first.version.src)
  const cleared = await save({ type: 'grade', sourceVersionId, operations: [] })
  assert.equal(cleared.version.src, first.version.src)
  assert.equal(db.getArtworkEditRecipe(artworkId, cleared.version.id), undefined)
  await db.saveArtworkVersion({ id: 'second', src, artworkId, prompt: 'second', createdAt: 2 })
  const second = await save(basic({ flipX: true }), 'second')
  assert.equal(second.version.versionNumber, 2)
  assert.equal(second.applied, undefined)
  assert.equal(db.listArtworks(canvasId)[0].src, first.version.src)
  await db.applyArtworkVersion(artworkId, second.version.id)
  const reopened = await open()
  const go = (cursor: number) => reopened.navigateEditorHistory(artworkId, reopened.getEditorHistory(artworkId).revision, cursor)
  await go(2)
  assert.deepEqual(reopened.listArtworkVersions(artworkId).map(v => v.id), ['second', grade.version.id])
  assert.equal(reopened.listArtworks(canvasId)[0].src, grade.version.src)
  await go(0)
  assert.equal(reopened.listArtworks(canvasId)[0].src, src)
  await go(5)
  assert.deepEqual(reopened.listArtworkVersions(artworkId).map(v => v.id), [second.version.id, cleared.version.id])
  assert.equal(reopened.listArtworks(canvasId)[0].src, second.version.src)
})

test('stale workers and failed disk writes cannot replace a newer edit or leave a partial history entry', async t => {
  const { db, save, request, open } = await setup(t)
  const stale = request(basic({ flipY: true }))
  const winner = await save(basic({ rotation: 90 }))
  await assert.rejects(saveCurrentEdit(db, stale, renderPhotoWork), /未覆盖/)
  const persist = t.mock.method(db as unknown as { persist(): Promise<void> }, 'persist')
  persist.mock.mockImplementationOnce(async () => { throw new Error('disk full') })
  await assert.rejects(save(basic({ contrast: 160 })), /disk full/)
  assert.deepEqual(db.getEditorHistory(artworkId), winner.history)
  assert.deepEqual(db.listArtworkVersions(artworkId), [winner.version])
  assert.deepEqual((await open()).listArtworkVersions(artworkId), [winner.version])
  const retried = await save(basic({ contrast: 160 }))
  assert.equal(retried.history.revision, winner.history.revision + 1)
})

test('autosave coalesces input and drains the last change even when a write is still pending', async t => {
  const { db, request } = await setup(t)
  const writes: CurrentEditRequest[] = []
  const queue = new EditAutosave(async input => {
    writes.push(input)
    return saveCurrentEdit(db, input, renderPhotoWork)
  }, () => {}, () => {})
  queue.schedule(request(basic({ brightness: 110 })))
  queue.schedule(request(basic({ brightness: 120 })))
  const first = queue.flush()
  queue.schedule(request(basic({ brightness: 125 })))
  queue.schedule(request(basic({ brightness: 130 })))
  assert.equal(first, queue.flush())
  await first
  assert.equal(writes.length, 2)
  assert.notEqual(writes[1].versionId, v1)
  assert.equal(writes[1].expectedRevision, writes[0].expectedRevision + 1)
  assert.equal(queue.dirty, false)
  assert.equal(db.listArtworkVersions(artworkId)[0].adjustment?.settings.brightness, 130)
})

test('an unsuccessful autosave stays dirty until an explicit retry succeeds', async t => {
  const { db, request } = await setup(t)
  let fail = true
  const statuses: string[] = []
  const queue = new EditAutosave(async input => {
    if (fail) throw new Error('disk full')
    return saveCurrentEdit(db, input, renderPhotoWork)
  }, () => {}, status => statuses.push(status))
  queue.schedule(request(basic({ rotation: 180 })))
  assert.equal(await queue.flush(), false)
  assert.equal(statuses.at(-1), 'failed')
  assert.equal(queue.dirty, true)
  fail = false
  await queue.flush()
  assert.equal(statuses.at(-1), 'saved')
  assert.equal(queue.dirty, false)
  assert.equal(db.listArtworkVersions(artworkId)[0].adjustment?.settings.rotation, 180)
})

test('the bounded history keeps its earliest reachable saved head and drops obsolete previews', async t => {
  const { db, save } = await setup(t)
  const ids: string[] = []
  for (let i = 1; i <= 65; i++) ids.push((await save(basic({ brightness: 100 + i }))).version.id)
  const history = db.getEditorHistory(artworkId)
  assert.equal(history.entries.length, 60)
  assert.equal(db.getArtworkSource(artworkId, ids[0]), undefined)
  assert.ok(db.getArtworkSource(artworkId, v1))
  await db.navigateEditorHistory(artworkId, history.revision, 0)
  assert.equal(db.getArtworkReference(artworkId)?.currentVersionId, ids[5])
  await save(basic({ brightness: 85 }))
  assert.equal(db.getEditorHistory(artworkId).entries.length, 2)
  assert.equal(db.listArtworkVersions(artworkId).length, 1)
})

test('a history update during rendering blocks stale output, then allows an explicit retry on the same head', async t => {
  const { db, src, request } = await setup(t)
  const queue = new EditAutosave(input => saveCurrentEdit(db, input, async work => {
    if (input.expectedRevision === 1) {
      await db.saveArtworkVersion({ id: 'other', src, artworkId, prompt: 'test', createdAt: 2 }, undefined,
        { kind: 'photo', label: '精修', sourceVersionId: v1 })
    }
    return renderPhotoWork(work)
  }), () => {}, () => {})
  queue.schedule(request(basic({ contrast: 88 })))
  assert.equal(await queue.flush(), false)
  assert.equal(queue.dirty, true)
  const history = db.getEditorHistory(artworkId)
  assert.equal(history.entries.at(-1)?.label, '精修')
  assert.equal(db.getArtworkReference(artworkId)?.currentVersionId, v1)
  assert.equal(await queue.retry('other', history.revision), undefined)
  assert.equal(queue.dirty, true)
  await queue.retry(v1, history.revision)
  assert.equal(queue.dirty, false)
  assert.deepEqual(db.getEditorHistory(artworkId).entries.map(entry => entry.label), ['初始状态', '精修', '基础调整'])
})
