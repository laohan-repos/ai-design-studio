import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { StudioDatabase } from '../electron/database'
import { testDatabase } from './test-database'

const canvasId = 'default-canvas'
const artworks = Array.from({ length: 20 }, (_, i) => ({
  id: `artwork-${i}`, canvasId, src: 'data:image/png;base64,AQ==', prompt: '',
  createdAt: i, width: 320, x: i, y: 0
}))
const moves = artworks.map(({ id, x }) => ({ id, x: x - 20.5, y: 3.25 }))

async function setup(t: TestContext) {
  const { open } = await testDatabase(t)
  const db = await open()
  await db.saveArtworks(artworks)
  const persist = t.mock.method(db as unknown as { persist(): Promise<void> }, 'persist')
  return { db, open, persist }
}

function positions(db: StudioDatabase) {
  return db.listArtworks(canvasId).reverse().map(({ id, x, y }) => ({ id, x, y }))
}

test('one multi-selection drag performs a single durable save', async t => {
  const { db, open, persist } = await setup(t)
  const result = await db.moveArtworks(moves, canvasId)
  assert.equal(persist.mock.callCount(), 1)
  assert.equal(result.canvasId, canvasId)
  const reopened = await open()
  assert.equal(reopened.listCanvases()[0].updatedAt, result.updatedAt)
  assert.deepEqual(positions(reopened), moves)
})

test('a missing image, mixed canvas, duplicate or invalid coordinate rolls back the whole drag', async t => {
  const { db, persist } = await setup(t)
  await db.createCanvas('other', 'Other')
  await db.saveArtworks([{ ...artworks[0], id: 'outside', canvasId: 'other' }])
  const before = positions(db)
  const saves = persist.mock.callCount()
  for (const invalid of [{ ...moves[1], id: 'missing' }, { ...moves[1], id: 'outside' }, moves[0], { ...moves[1], x: NaN }]) {
    await assert.rejects(db.moveArtworks([moves[0], invalid], canvasId))
    assert.deepEqual(positions(db), before)
  }
  assert.equal(persist.mock.callCount(), saves)
})

test('a disk error rolls back all positions before the next queued MCP move', async t => {
  const { db, open, persist } = await setup(t)
  const expected = positions(db)
  persist.mock.mockImplementationOnce(async () => { throw new Error('disk full') })
  const failed = db.moveArtworks(moves, canvasId)
  const next = db.moveArtwork(moves[0].id, 99, -10)
  await assert.rejects(failed, /disk full/)
  const { updatedAt, ...result } = await next
  assert.deepEqual(result, { artworkId: moves[0].id, x: 99, y: -10, canvasId })
  expected[0] = { id: moves[0].id, x: 99, y: -10 }
  assert.deepEqual(positions(db), expected)
  assert.deepEqual(positions(await open()), expected)
})
