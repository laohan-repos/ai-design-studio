import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import initSqlJs from 'sql.js'
import { createCanvas } from '@napi-rs/canvas'
import { StudioDatabase } from '../electron/database'
import { artworkThumbnail, artworkUrl, parseArtworkUrl } from '../src/lib/artwork-url'

async function temporaryFile(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'chutu-storage-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return join(dir, '旧版画布.db')
}

test('only local, version-specific image URLs with supported sizes are accepted', () => {
  const src = artworkUrl('图片/1', 'v?#2')
  assert.deepEqual(parseArtworkUrl(src), { artworkId: '图片/1', versionId: 'v?#2', edge: 384 })
  assert.equal(artworkThumbnail(src, 0), artworkUrl('图片/1', 'v?#2', 0))
  assert.equal(artworkThumbnail('data:image/png;base64,AQ==', 96), 'data:image/png;base64,AQ==')
  for (const invalid of [src.replace('local', 'remote'), src + '&foo=1', src.replace('384', '4096'),
    'chutu-image://local/v/%ZZ/test?edge=0', 'file:///tmp/a.png']) {
    assert.equal(parseArtworkUrl(invalid), undefined)
  }
})

test('old sql.js files load without inline pixels, keep legacy coordinates and round-trip through SQLite', async t => {
  const file = await temporaryFile(t)
  const sql = await initSqlJs({ locateFile: file => createRequire(import.meta.url).resolve('sql.js/dist/' + file) })
  const legacy = new sql.Database()
  const bytes = createCanvas(256, 256).toBuffer('image/png')
  legacy.run(`CREATE TABLE artworks (id TEXT PRIMARY KEY, mime_type TEXT, image_data BLOB, prompt TEXT,
    created_at INTEGER, canvas_x REAL, canvas_y REAL, canvas_width REAL)`)
  legacy.run("INSERT INTO artworks VALUES ('a','application/octet-stream',?,'原图',1,-50,7,320)", [bytes])
  await writeFile(file, legacy.export())
  legacy.close()
  const db = await StudioDatabase.open(file, { imageUrls: true })
  try {
    const [artwork] = db.listArtworks('default-canvas')
    assert.equal(artwork.src, artworkUrl('a', 'original-a', 384))
    assert.equal(db.listCanvases()[0].coverSrc, artworkThumbnail(artwork.src, 96))
    assert.equal(db.listArtworkVersions('a')[0].src, artworkThumbnail(artwork.src, 0))
    assert.deepEqual([artwork.x, artwork.y], [-50, 7])
    assert.equal(db.getArtworkSource('a')!.mime, 'image/png')
    assert.deepEqual(db.getArtworkSource('a')!.bytes, bytes)
    await db.moveArtwork('a', 18.75, 3)
    const [meta] = db.listArtworkMetadata('default-canvas', 1, 0)
    assert.deepEqual([meta.x, meta.y], [18.75, 3])
    const edited = await db.commitCurrentEdit({ artworkId: 'a', versionId: 'original-a', label: '调色',
      expectedRevision: db.getEditorHistory('a').revision, bytes, mime: 'image/png' })
    assert.notEqual(edited.version.src, artworkThumbnail(artwork.src, 0))
    assert.equal(db.listArtworks('default-canvas')[0].src, artworkThumbnail(edited.version.src, 384))
    assert.equal(edited.applied?.version.src, edited.version.src)
  } finally { db.close() }
  const check = new sql.Database(await readFile(file))
  assert.equal(check.exec('PRAGMA integrity_check')[0].values[0][0], 'ok')
  assert.deepEqual(check.exec('SELECT x,y FROM artwork_positions')[0].values[0], [18.75, 3])
  assert.deepEqual(check.exec('PRAGMA foreign_key_check'), [])
  check.close()
})

test('after process interruption the next single-instance startup recovers the last committed data', async t => {
  const file = await temporaryFile(t)
  const db = await StudioDatabase.open(file)
  await db.renameCanvas('default-canvas', '已提交')
  db.close()
  // Force dirty pages out of the tiny cache, then exit without committing or closing.
  execFileSync(process.execPath, ['-e', `
    const {DatabaseSync: Database} = require('node:sqlite')
    const db = new Database(process.argv[1])
    db.exec("PRAGMA cache_size=2; BEGIN IMMEDIATE; UPDATE canvases SET name='partial'; CREATE TABLE spill(data); INSERT INTO spill VALUES(zeroblob(100000))")
    process.exit(0)
  `, file])
  const reopened = await StudioDatabase.open(file)
  try {
    assert.equal(reopened.listCanvases()[0].name, '已提交')
    await reopened.renameCanvas('default-canvas', '恢复后可写')
  } finally { reopened.close() }
})
