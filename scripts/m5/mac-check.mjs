// Exercise the unmodified DMG payloads with their existing preload and storage.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { architecture, baseline, candidate, platform, removeStage, run, sha, stage, version, withVolume } from './mac-dmg.mjs'

const { _electron } = createRequire(import.meta.url)(process.env.CHUTU_PLAYWRIGHT || 'playwright-core')
const photo = 'docs/m5/assets/sony-a5000.png'
const report = {
  host: run('sw_vers', '-productVersion'), cpu: run('uname', '-m'), architecture,
  sourceSHA256: sha(photo), releaseSHA256: sha(baseline), candidateSHA256: sha(candidate), launches: []
}
const install = join(stage, 'Applications', '出图.app')
const executable = join(install, 'Contents/MacOS/Chutu')
const canvasId = 'default-canvas'
const artworkId = 'm5-product'
const homeOf = profile => join(stage, profile)
const dataOf = profile => join(homeOf(profile), 'Library/Application Support/lumina-ai-design-studio')
const dbFile = profile => join(dataOf(profile), 'lumina-studio.db')
const baseOptions = { format: 'png', size: 'current' }
console.log('Isolated test directory', stage)

function installFrom(file) {
  withVolume(file, original => {
    run('ditto', original, install)
    assert.equal(run('lipo', '-archs', executable), architecture)
    assert.equal(run('plutil', '-extract', 'CFBundleIdentifier', 'raw', join(install, 'Contents/Info.plist')), 'com.lumina.aidesignstudio')
    run('codesign', '--verify', '--deep', '--strict', install)
    if (file === candidate) {
      const base = join(install, 'Contents/Resources/app')
      for (const folder of ['out/main', 'out/preload', 'out/renderer']) {
        for (const path of readdirSync(folder, { recursive: true, withFileTypes: true })) {
          if (!path.isFile()) continue
          const name = join(path.parentPath, path.name)
          assert.equal(sha(join(base, name)), sha(name), name)
        }
      }
    }
  })
}

async function start(profile, expected, use) {
  const home = homeOf(profile)
  const userData = dataOf(profile)
  const downloads = join(home, 'Downloads')
  mkdirSync(userData, { recursive: true })
  mkdirSync(downloads, { recursive: true })
  // Chrome's --user-data-dir alone is insufficient. Both releases derive
  // the database location from Cocoa's appData directory on launch.
  const instance = await _electron.launch({
    executablePath: executable, args: ['--user-data-dir=' + userData], timeout: 120000,
    env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home }
  })
  try {
    const page = await instance.firstWindow({ timeout: 90000 })
    const env = await instance.evaluate(({ app }) => ({
      version: app.getVersion(), arch: process.arch, electron: process.versions.electron, packaged: app.isPackaged,
      data: app.getPath('userData'), downloads: app.getPath('downloads')
    }))
    assert.equal(realpathSync(env.data), realpathSync(userData))
    assert.equal(realpathSync(env.downloads), realpathSync(downloads))
    assert.equal(env.version, expected)
    assert.equal(env.arch, platform)
    assert.ok(env.packaged)
    await page.waitForFunction(() => !!window.studio?.listCanvases, null, { timeout: 15000 })
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    const result = await use(page)
    assert.deepEqual(errors, [])
    const record = { profile, version: env.version, arch: env.arch, runtime: env.electron, ...result }
    console.log(record)
    report.launches.push(record)
    return result
  } finally {
    await instance.close()
  }
}

function checkPNG(output, width, height) {
  const bytes = readFileSync(output.path)
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(bytes.readUInt32BE(16), width)
  assert.equal(bytes.readUInt32BE(20), height)
  assert.ok(bytes.length > 50000)
  return sha(output.path)
}

async function seed(page) {
  const src = 'data:image/png;base64,' + readFileSync(photo).toString('base64')
  const output = await page.evaluate(async ({ canvasId, artworkId, src, baseOptions }) => {
    const s = window.studio
    await s.renameCanvas(canvasId, 'M5 影像')
    const createdAt = Date.now()
    await s.saveArtworks([{ id: artworkId, canvasId, src, createdAt, prompt: 'Sony A5000', x: 17, y: 18, width: 320 }])
    await s.saveArtworkVersion({ id: 'm5-v2', artworkId, src, createdAt: createdAt + 1, prompt: '备份版本' })
    const { revision } = await s.openPoster(artworkId)
    await s.editPoster({ artworkId, revision, operations: [
      { op: 'set_background', background: { type: 'solid', color: '#f4f5f6' } },
      { op: 'upsert_text', layer: { id: 'price', text: '¥ 1699', x: 60, y: 68, width: 550, fontSize: 88,
        color: '#153051', weight: 'bold', align: 'left', visible: true } }
    ] })
    return s.exportPoster(artworkId, baseOptions)
  }, { canvasId, artworkId, src, baseOptions })
  return { squareSHA256: checkPNG(output, 1080, 1080) }
}

async function checkMigrated(page, restart) {
  const state = await page.evaluate(async ({ canvasId, artworkId, baseOptions, restart }) => {
    const s = window.studio
    const canvas = (await s.listCanvases()).find(x => x.id === canvasId)
    const versions = await s.listArtworkVersions(artworkId)
    const original = await s.openPoster(artworkId)
    const square = await s.exportPoster(artworkId, baseOptions)
    if (!restart) {
      const copy = await s.duplicateDesign({ artworkId, revision: original.revision, name: '竖版交付' })
      const doc = await s.designEditor.openPoster(copy.designId)
      await s.designEditor.editPoster({ artworkId: copy.designId, revision: doc.revision, operations: [
        { op: 'set_canvas_size', width: 1080, height: 1620, anchor: 'center' },
        { op: 'upsert_text', layer: { ...doc.textLayers[0], y: 132, text: '¥ 1599' } }
      ] })
      await s.setImageQueuePaused(true)
    }
    const designs = await s.listDesigns(canvasId)
    const id = designs[0].designId
    const doc = await s.designEditor.openPoster(id)
    const portrait = await s.designEditor.exportPoster(id, baseOptions)
    return {
      name: canvas.name, versions: versions.map(v => v.versionNumber), count: designs.length, id,
      basePrice: original.textLayers[0].text, newPrice: doc.textLayers[0].text,
      paused: (await s.listImageJobs()).paused, square, portrait
    }
  }, { canvasId, artworkId, baseOptions, restart })
  assert.equal(state.name, 'M5 影像')
  assert.deepEqual(state.versions, [2, 1])
  assert.equal(state.count, 1)
  assert.equal(state.basePrice, '¥ 1699')
  assert.equal(state.newPrice, '¥ 1599')
  assert.equal(state.paused, true)
  return { designId: state.id, versions: state.versions, basePrice: state.basePrice, newPrice: state.newPrice,
    queuePaused: state.paused, squareSHA256: checkPNG(state.square, 1080, 1080), portraitSHA256: checkPNG(state.portrait, 1080, 1620) }
}

function checkDatabase(path, schema) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, schema)
    const rows = db.prepare('SELECT id, image_data FROM artwork_versions WHERE artwork_id = ? ORDER BY version_number').all(artworkId)
    assert.equal(rows.length, 2)
    for (const row of rows) assert.ok(Buffer.from(row.image_data).equals(readFileSync(photo)))
  } finally { db.close() }
}

installFrom(baseline)
const before = await start('upgrade', '1.0.0', seed)
checkDatabase(dbFile('upgrade'), 0)
renameSync(install, join(stage, 'previous.app'))
installFrom(candidate)
const after = await start('upgrade', version, page => checkMigrated(page, false))
const restored = await start('upgrade', version, page => checkMigrated(page, true))
assert.deepEqual(after, restored)
checkDatabase(dbFile('upgrade'), 4)
const backups = readdirSync(dataOf('upgrade')).filter(n => n.startsWith('lumina-studio.db.before-designs-'))
assert.equal(backups.length, 1)
checkDatabase(join(dataOf('upgrade'), backups[0], 'original.db'), 0)
const clean = await start('fresh', version, seed)
checkDatabase(dbFile('fresh'), 4)
assert.equal(clean.squareSHA256, after.squareSHA256)
report.baselinePngIdentical = before.squareSHA256 === after.squareSHA256
assert.ok(report.baselinePngIdentical, '升级前后方图像素输出不一致')
report.verified = ['dmg', 'codesign', 'oldLibrary', 'schema0to4', 'originalBackup', 'sourceBytes', 'freshInstall', 'restart', 'squarePNG', 'portraitPNG']
writeFileSync(candidate + '.check.json', JSON.stringify(report, null, 2) + '\n')
console.log('PASS', candidate)
removeStage()
