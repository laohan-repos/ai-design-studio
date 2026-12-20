// Run only on a clean Windows test account. Uses the actual NSIS installers,
// application process and localhost MCP service. No paid model or test IPC.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { release } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'

assert.equal(process.platform, 'win32', '只在 Windows 测试账号中运行')
const mode = process.argv[2]
assert.ok(['clean', 'upgrade'].includes(mode), '请指定 clean 或 upgrade 并使用全新测试账号')
const powershell = script => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 15000 }).trim()
const arch = { '12': 'arm64', '9': 'x64' }[powershell('(Get-CimInstance Win32_Processor | Select-Object -First 1).Architecture')]
assert.ok(arch, '需要 Windows x64 或 ARM64')
const base = resolve('release')
const rc = join(base, 'm5')
const profile = join(process.env.APPDATA, 'lumina-ai-design-studio')
const installed = join(process.env.LOCALAPPDATA, 'Programs', 'Chutu')
const exe = join(installed, 'Chutu.exe')
const dbName = 'lumina-studio.db'
const image = resolve(process.argv[3] ?? 'docs/m5/assets/sony-a5000.png')
const regPath = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Chutu'
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const { baseline, candidate } = read(join(rc, 'windows-' + arch + '-checks.json'))
const target = join(rc, candidate.file)
const legacy = join(base, baseline.file)
assert.ok(!existsSync(profile) && !existsSync(installed) && !existsSync(installed + '.before-m5'), '已有出图文件，改用干净的 Windows 测试账号')
assert.ok(!powershell("Get-Process -Name Chutu -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id; exit 0"), '请退出出图')
assert.equal(candidate.arch, arch)
assert.equal(candidate.file, 'Chutu-1.1.0-rc.1-win-' + arch + '-setup.exe')
assert.equal(baseline.file, 'Chutu-1.0.0-win-' + arch + '-setup.exe')
assert.equal(hash(target), candidate.sha256)
if (mode === 'upgrade') assert.equal(hash(legacy), baseline.sha256)
const report = { mode, arch, windows: release(), candidate: candidate.sha256, image: hash(image) }
const probe = createServer()
probe.listen(38473, '127.0.0.1')
await once(probe, 'listening')
await new Promise(resolve => probe.close(resolve))

function install(path, manifest) {
  execFileSync(path, ['/S'], { timeout: 300000 })
  const app = join(installed, 'resources/app')
  assert.equal(read(join(app, 'package.json')).version, manifest.version)
  assert.equal(readFileSync(join(installed, 'version'), 'utf8').trim(), manifest.runtime)
  const skia = join(app, 'node_modules/@napi-rs/canvas-win32-' + arch + '-msvc/skia.win32-' + arch + '-msvc.node')
  assert.equal(hash(skia), manifest.nativeSha256)
  for (const file of [exe, skia]) {
    const buf = readFileSync(file)
    assert.equal(buf.readUInt16LE(buf.readUInt32LE(60) + 4), arch === 'x64' ? 0x8664 : 0xaa64)
  }
  assert.ok(existsSync(join(installed, 'Uninstall Chutu.exe')))
  const info = execFileSync('reg.exe', ['query', regPath, '/v', 'DisplayVersion', '/reg:32'], { encoding: 'utf8' })
  assert.ok(info.includes(manifest.version), '卸载表版本号有误')
  console.log('Installed', manifest.version, arch)
}

const secret = randomBytes(32).toString('base64url')
let id = 0
async function call(name, args = {}) {
  const response = await fetch('http://127.0.0.1:38473/mcp', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
  })
  assert.ok(response.ok, name + ' HTTP ' + response.status)
  const { error, result } = await response.json()
  assert.ok(!error && !result?.isError && result?.structuredContent, name + ' 失败')
  return result.structuredContent
}

async function run(action) {
  const proc = spawn(exe, [], { stdio: 'ignore' })
  const closed = once(proc, 'exit')
  try {
    for (let i = 0; ; i++) {
      assert.equal(proc.exitCode, null, '启动中意外退出')
      try { await call('list_canvases'); break }
      catch (err) {
        if (err.cause?.code !== 'ECONNREFUSED' || i >= 300) throw err
        await wait(500)
      }
    }
    await action()
  } finally {
    if (proc.exitCode === null && proc.pid) {
      powershell('$p=Get-Process -Id ' + proc.pid + '; for ($i=0; $i -lt 40; $i++) { $p.Refresh(); if ($p.CloseMainWindow()) { exit 0 }; Start-Sleep -Milliseconds 200 }; exit 1')
      const timer = setTimeout(() => { throw new Error('出图未能正常退出') }, 30000)
      try { assert.equal((await closed)[0], 0) } finally { clearTimeout(timer) }
    }
  }
}

function inspectDb(file, expected) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, expected)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM artworks').get().n, 1)
    const original = db.prepare('SELECT image_data FROM artwork_versions WHERE artwork_id = ?').get(artworkId)
    assert.ok(Buffer.from(original.image_data).equals(readFileSync(image)), '升级后商品原图内容有变化')
  } finally { db.close() }
}

let canvasId, artworkId, design, revision
const price = { id: 'm5price', x: 70, y: 104, width: 460, fontSize: 56,
  color: '#154117', weight: 'bold', align: 'left', visible: true, text: '¥ 1299' }
const operation = { op: 'upsert_text', layer: price }
async function createPoster() {
  const { canvas } = await call('create_canvas', { name: 'M5 · Windows' })
  canvasId = canvas.id
  artworkId = (await call('import_local_image', { canvasId, filePath: image })).artworkId
  const { poster } = await call('open_poster', { artworkId })
  const edited = await call('edit_poster', { artworkId, revision: poster.revision, operations: [operation] })
  revision = edited.poster.revision
  assert.equal(edited.poster.textLayers.find(t => t.id === price.id)?.text, price.text)
}

async function checkPoster() {
  const { artworks } = await call('list_artworks', { canvasId })
  assert.equal(artworks[0]?.id, artworkId)
  const { poster } = await call('open_poster', { artworkId })
  assert.equal(poster.revision, revision)
  assert.equal(poster.textLayers.find(t => t.id === price.id)?.text, price.text)
}
async function portrait() {
  const { document } = await call('get_design', { designId: design.designId })
  assert.equal(document.textLayers.find(t => t.id === price.id)?.text, price.text)
  const file = await call('export_design', { designId: design.designId, expectedRevision: document.revision,
    requestId: randomUUID(), name: 'M5 Windows ' + mode, format: 'png', size: 'portrait' })
  const bytes = readFileSync(file.path)
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(bytes.readUInt32BE(16), 1080)
  assert.equal(bytes.readUInt32BE(20), 1620)
  return hash(file.path)
}

// Only a newly created test profile can ever be touched. A fresh token is
// never printed, stored in the report or passed as a command line argument.
mkdirSync(profile)
const settings = join(profile, 'mcp-settings.json')
writeFileSync(settings, JSON.stringify({ enabled: true, token: secret }), { flag: 'wx' })
// Even a failed test must not leave MCP enabled on the next launch. Limit
// cleanup to the new test profile, provided its owner has not rotated the key.
function disableTestService() {
  if (!existsSync(settings)) return
  const current = read(settings)
  if (current.enabled && current.token === secret) writeFileSync(settings, JSON.stringify({ ...current, enabled: false }))
}
process.once('exit', disableTestService)
if (mode === 'upgrade') {
  report.baseline = baseline.sha256
  install(legacy, baseline)
  await run(createPoster)
  inspectDb(join(profile, dbName), 0)
}
install(target, candidate)
await run(async () => {
  if (mode === 'clean') await createPoster()
  await checkPoster()
  const { design: fresh } = await call('create_design', { canvasId, artworkId, requestId: randomUUID(), name: 'M5 Windows' })
  design = fresh
  const edit = await call('edit_design', { designId: design.designId, expectedRevision: design.revision,
    requestId: randomUUID(), operations: [operation] })
  assert.equal(edit.applied, true)
  report.firstExport = await portrait()
  assert.equal((await call('set_image_queue_paused', { paused: true })).paused, true)
})
inspectDb(join(profile, dbName), 4)
await run(async () => {
  await checkPoster()
  assert.equal((await call('list_image_jobs')).paused, true)
  await call('set_image_queue_paused', { paused: false })
  report.secondExport = await portrait()
  assert.equal(report.firstExport, report.secondExport)
})
inspectDb(join(profile, dbName), 4)
const backups = readdirSync(profile).filter(file => file.startsWith(dbName + '.before-'))
assert.equal(backups.length, mode === 'upgrade' ? 1 : 0)
if (mode === 'upgrade') {
  inspectDb(join(profile, backups[0], 'original.db'), 0)
  assert.equal(read(join(installed + '.before-m5', 'resources/app/package.json')).version, baseline.version)
}
disableTestService()
report.passedAt = new Date().toISOString()
report.backups = backups.length
const result = join(rc, 'tested-win-' + arch + '-' + mode + '-' + Date.now() + '.json')
writeFileSync(result, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
console.log('PASS', result)
