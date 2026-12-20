import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createStudioMcpTools } from '../electron/mcp-tools'
import type { PhotoEdits } from '../electron/photo-edits'
import { PosterService } from '../electron/poster-service'
import { Database } from '../electron/sqlite'
import { testDatabase } from './test-database'

const artworkId = 'product'

function png(color: string, painted = false) {
  const image = createCanvas(96, 96)
  const ctx = image.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 96, 96)
  if (painted) {
    ctx.fillStyle = '#00ff00'
    ctx.fillRect(36, 36, 24, 24)
  }
  return image.toBuffer('image/png')
}

// Write the pre-design schema directly. Using today's save methods here would
// silently upgrade the fixture before the compatibility checks even run.
async function legacyProject(t: TestContext) {
  const { root, open } = await testDatabase(t)
  const file = join(root, 'studio.db')
  const sql = new Database(file)
  const initial = {
    width: 96, height: 96, background: { type: 'image', artworkId: 'deleted', versionId: 'yellow' },
    subject: { x: 0, y: 0, width: 96, height: 96, opacity: 1, rotation: 0, brightness: 100, saturation: 100, visible: true },
    mask: { type: 'none' }, shadow: { visible: false, opacity: 0.2, color: '#000000' },
    textLayers: [], imageLayers: [], layerOrder: ['subject']
  }
  const hide = { mode: 'hide', radius: 0.1, points: [{ x: 0.25, y: 0.25 }] }
  const masked = { ...initial, layerMasks: { subject: { base: { type: 'reveal' }, strokes: [hide] } } }
  const painted = { ...masked, pixelLayers: { subject: { width: 96, height: 96, tiles: { '0,0': 'patch' } } } }
  const history = {
    revision: 6, cursor: 2, baseline: { appliedVersionId: 'red', poster: initial },
    steps: [
      { entry: { kind: 'initial', label: '初始状态', view: 'photo', versionId: 'red' } },
      { entry: { kind: 'photo', label: '基础调整', view: 'photo', versionId: 'blue' }, replacesVersionId: 'red', appliedVersionId: 'blue' },
      { entry: { kind: 'mask', label: '画笔隐藏', view: 'poster', versionId: 'blue' }, poster: masked },
      { entry: { kind: 'layers', label: '画笔', view: 'poster', versionId: 'blue' }, poster: painted }
    ]
  }
  try {
    sql.exec(`
      CREATE TABLE artworks (id TEXT PRIMARY KEY, canvas_id TEXT, mime_type TEXT, image_data BLOB, prompt TEXT,
        created_at INTEGER, canvas_x REAL, canvas_y REAL, canvas_width REAL, current_version_id TEXT);
      CREATE TABLE artwork_versions (id TEXT PRIMARY KEY, artwork_id TEXT, mime_type TEXT, image_data BLOB,
        prompt TEXT, created_at INTEGER, version_number INTEGER, superseded INTEGER DEFAULT 0);
      CREATE TABLE posters (artwork_id TEXT PRIMARY KEY, source_version_id TEXT, revision INTEGER, content_json TEXT, history_json TEXT);
      CREATE TABLE editor_histories (artwork_id TEXT PRIMARY KEY, state_json TEXT);
      CREATE TABLE poster_pixel_tiles (artwork_id TEXT, id TEXT, image_data BLOB, PRIMARY KEY (artwork_id, id));
      CREATE TABLE poster_retained_sources (source_id TEXT, version_id TEXT, image_data BLOB, PRIMARY KEY (source_id, version_id));
    `)
    sql.run("INSERT INTO artworks VALUES ('product','default-canvas','image/png',?,'旧稿',1,-7,42,320,'blue')", [png('blue')])
    sql.run("INSERT INTO artwork_versions VALUES ('red','product','image/png',?,'旧稿',1,1,1)", [png('red')])
    sql.run("INSERT INTO artwork_versions VALUES ('blue','product','image/png',?,'旧稿',1,1,0)", [png('blue')])
    sql.run("INSERT INTO posters VALUES ('product','blue',4,?,'[]')", [JSON.stringify(masked)])
    sql.run("INSERT INTO editor_histories VALUES ('product',?)", [JSON.stringify(history)])
    sql.run("INSERT INTO poster_pixel_tiles VALUES ('product','patch',?)", [png('blue', true)])
    sql.run("INSERT INTO poster_retained_sources VALUES ('deleted','yellow',?)", [png('yellow')])
  } finally { sql.close() }
  const reopen = async () => {
    const db = await open()
    return { db, posters: new PosterService(db, root, () => {}) }
  }
  return { reopen, file, history }
}

async function exported(posters: PosterService) {
  return readFile((await posters.export(artworkId, { size: 'current', format: 'png' })).path)
}

test('an interrupted schema upgrade leaves the original database intact and can be retried', async t => {
  const { file, reopen } = await legacyProject(t)
  const snapshot = () => {
    const sql = new Database(file, { readOnly: true })
    try {
      return {
        schema: sql.rows('SELECT name, sql FROM sqlite_master ORDER BY name'),
        version: sql.rows('PRAGMA user_version'),
        poster: sql.rows('SELECT * FROM posters'),
        history: sql.rows('SELECT * FROM editor_histories')
      }
    } finally { sql.close() }
  }
  const before = snapshot()
  const exec = Database.prototype.exec
  const interrupted = t.mock.method(Database.prototype, 'exec', function (this: Database, statement: string) {
    if (/^COMMIT\b/i.test(statement.trim())) throw new Error('interrupted migration')
    return exec.call(this, statement)
  })
  try { await assert.rejects(reopen(), /interrupted migration/) }
  finally { interrupted.mock.restore() }
  assert.deepEqual(snapshot(), before)
  assert.equal((await reopen()).posters.get(artworkId).revision, 4)
})

test('pre-design project keeps its mixed history, deleted background and redo-only paint tile across upgrade and restart', async t => {
  const { reopen, history } = await legacyProject(t)
  const { db, posters } = await reopen()
  assert.deepEqual(posters.getEditorHistory(artworkId), {
    artworkId, revision: history.revision, cursor: history.cursor, entries: history.steps.map(step => step.entry)
  })
  const masked = await exported(posters)
  await posters.navigateEditorHistory(artworkId, history.revision, 3)
  const painted = await exported(posters)
  const ctx = createCanvas(96, 96).getContext('2d')
  ctx.drawImage(await loadImage(painted), 0, 0)
  const pixel = (n: number) => [...ctx.getImageData(n, n, 1, 1).data]
  assert.deepEqual(pixel(12), [0, 0, 255, 255])
  assert.deepEqual(pixel(24), [255, 255, 0, 255])
  assert.deepEqual(pixel(48), [0, 255, 0, 255])
  await posters.navigateEditorHistory(artworkId, history.revision + 1, 0)
  assert.deepEqual(db.getArtworkSource(artworkId)?.bytes, png('red'))
  db.close()

  const next = await reopen()
  assert.equal(next.posters.getEditorHistory(artworkId).cursor, 0)
  await next.posters.navigateEditorHistory(artworkId, history.revision + 2, 2)
  assert.deepEqual(next.db.getArtworkSource(artworkId)?.bytes, png('blue'))
  assert.deepEqual(await exported(next.posters), masked)
  await next.posters.navigateEditorHistory(artworkId, history.revision + 3, 3)
  assert.deepEqual(await exported(next.posters), painted)
})

test('failed legacy poster writes roll back pixels and history together, then allow only one writer per revision', async t => {
  const { reopen, file } = await legacyProject(t)
  const { posters } = await reopen()
  const before = await exported(posters)
  const history = posters.getEditorHistory(artworkId)
  const revision = posters.get(artworkId).revision
  const sql = new Database(file)
  try {
    sql.exec("CREATE TRIGGER fail_history BEFORE UPDATE ON editor_histories BEGIN SELECT RAISE(ABORT, 'write failed'); END")
    await assert.rejects(posters.paintLayerPixels({ artworkId, revision, layerId: 'subject',
      stroke: { type: 'eraser', opacity: 1, radius: 0.2, points: [{ x: 0.5, y: 0.5 }] } }), /write failed/)
    assert.deepEqual(sql.rows('SELECT id FROM poster_pixel_tiles'), [['patch']])
    sql.exec('DROP TRIGGER fail_history')
  } finally { sql.close() }
  assert.deepEqual(await exported(posters), before)
  assert.deepEqual(posters.getEditorHistory(artworkId), history)
  const move = (x: number) => posters.edit({ artworkId, revision, operations: [{ op: 'set_subject', subject: { x } }] })
  const [first, stale] = await Promise.allSettled([move(2), move(6)])
  assert.equal(first.status, 'fulfilled')
  assert.equal(stale.status, 'rejected')
  assert.equal(posters.get(artworkId).subject.x, 2)
  assert.equal(posters.getEditorHistory(artworkId).revision, history.revision + 1)
})

test('legacy MCP clients open, edit, undo and redo the default poster using artworkId', async t => {
  const { reopen } = await legacyProject(t)
  const { db, posters } = await reopen()
  const unavailable = (): never => { throw new Error('Unexpected request outside poster tools') }
  const server = createStudioMcpTools(db, unavailable, () => {}, posters,
    { retouch: unavailable, applyVersion: unavailable }, { photoEdits: {} as PhotoEdits, editorContext: unavailable }, unavailable)()
  const client = new Client({ name: 'legacy-client', version: '1' })
  const [agent, studio] = InMemoryTransport.createLinkedPair()
  t.after(async () => { await client.close(); await server.close() })
  await server.connect(studio)
  await client.connect(agent)
  const independent = await db.designs.duplicate({ artworkId, revision: 4, name: '独立副本' })
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: { artworkId, ...args } })
    assert.ok(!result.isError, JSON.stringify(result.content))
    return result.structuredContent
  }
  assert.deepEqual(await call('open_poster', { versionId: 'red' }), { poster: posters.get(artworkId) })
  assert.equal(posters.get(artworkId).sourceVersionId, 'blue')
  await call('edit_poster', { revision: 4, operations: [{ op: 'set_subject', subject: { x: 13 } }] })
  assert.equal(posters.get(artworkId).subject.x, 13)
  await call('undo_poster_edit', { revision: 5 })
  assert.equal(posters.get(artworkId).subject.x, 0)
  const history = posters.getEditorHistory(artworkId)
  assert.deepEqual(await call('get_editor_history'), { history })
  await call('navigate_editor_history', { revision: history.revision, cursor: history.cursor + 1 })
  assert.equal(posters.get(artworkId).subject.x, 13)
  assert.equal(db.designs.getPoster(independent.designId)?.content.subject.x, 0)
  assert.equal(db.designs.getEditorHistory(independent.designId).entries.length, 1)
  const list = await client.callTool({ name: 'list_canvases', arguments: {} })
  const { canvases } = list.structuredContent as { canvases: { designCount: number }[] }
  assert.equal(canvases[0].designCount, 1)
  const deletion = await client.callTool({ name: 'delete_canvas', arguments: { canvasId: independent.canvasId, confirm: true } })
  assert.equal(deletion.isError, true)
  assert.equal(db.designs.count(independent.canvasId), 1)
})
