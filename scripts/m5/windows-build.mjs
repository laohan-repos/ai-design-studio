// Cross-build on macOS. The only downloads are the project's pinned Electron
// distribution and target-specific Canvas binary. No publishing or signing.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const arch = process.argv[2]
assert.ok(['x64', 'arm64'].includes(arch), '请指定 x64 或 arm64')
const version = '1.1.0-rc.1'
const release = 'release/m5'
const candidate = join(release, 'Chutu-' + version + '-win-' + arch + '-setup.exe')
const original = 'release/Chutu-1.0.0-win-' + arch + '-setup.exe'
const machine = arch === 'arm64' ? 0xaa64 : 0x8664
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const lock = json('package-lock.json').packages
const electron = lock['node_modules/electron'].version
assert.equal(json('node_modules/electron/package.json').version, electron)
assert.ok(existsSync('out/main/main.js'), '请先运行 npm run build')
const checkOnly = process.argv[3] === '--check-only'
assert.ok(checkOnly || !existsSync(candidate), '同名候选包已存在，可加 --check-only 重新核对')
assert.equal(sha(original), arch === 'x64'
  ? 'c6a709c00c9339dae51391ece673c1c6870980b5ec173dc2f3a031421c5bf07d'
  : 'a598d0dc17c4542bc8bfcb7e618aadea3f9980d5bb5d5249afb000d54399dc28')
const stage = mkdtempSync(join(tmpdir(), 'm5-win-' + arch + '-'))
const cache = process.env.CHUTU_WIN_CACHE ?? stage
const payload = join(stage, 'payload')
const resources = join(payload, 'resources')
const app = join(resources, 'app')
const tools = join(homedir(), 'Library/Caches/electron-builder/7zip@1.0.0')
const cached7z = existsSync(tools) && readdirSync(tools).map(dir => join(tools, dir, 'bin/7zz')).find(existsSync)
const seven = process.env.SEVEN_ZIP || cached7z || '7zz'
const run = (cmd, args, cwd = stage) => execFileSync(cmd, args, { cwd, stdio: 'inherit' })
const paths = root => readdirSync(root, { recursive: true, withFileTypes: true })
  .map(e => ({ dir: e.isDirectory(), path: join(e.parentPath, e.name).slice(root.length + 1) }))
const files = root => paths(root).filter(e => !e.dir).map(e => e.path).sort()
function artifact(url, expected) {
  const file = join(cache, basename(url))
  if (!existsSync(file)) run('curl', ['-fsSL', '--proto', '=https', '--retry', '2', '--max-time', '240', '-o', file, url])
  const actual = expected.startsWith('sha512-') ? 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64') : sha(file)
  assert.equal(actual, expected, url)
  return file
}
function pe(path, expected) {
  const bytes = readFileSync(path)
  const header = bytes.readUInt32LE(60)
  assert.equal(bytes.readUInt16LE(0), 0x5a4d, path)
  assert.equal(bytes.readUInt32LE(header), 0x4550, path)
  assert.equal(bytes.readUInt16LE(header + 4), expected, path)
}

const archive = 'electron-v' + electron + '-win32-' + arch + '.zip'
const zip = artifact('https://github.com/electron/electron/releases/download/v' + electron + '/' + archive,
  json('node_modules/electron/checksums.json')[archive])
run(seven, ['x', '-y', '-bso0', '-o' + payload, zip])
renameSync(join(payload, 'electron.exe'), join(payload, 'Chutu.exe'))
renameSync(join(resources, 'default_app.asar'), join(stage, 'default_app.asar'))
mkdirSync(join(resources, 'ThirdPartyNotices'))
copyFileSync('electron/assets/yunet/LICENSE', join(resources, 'ThirdPartyNotices/YuNet-LICENSE.txt'))
run('magick', ['src/assets/chutu-app-icon.png', '-define', 'icon:auto-resize=256,64,48,32,16', join(stage, 'chutu.ico')], process.cwd())
copyFileSync(join(stage, 'chutu.ico'), join(resources, 'chutu.ico'))
mkdirSync(app)
const { name, productName, description, main, type } = json('package.json')
writeFileSync(join(app, 'package.json'), JSON.stringify({ name, productName, version, description, main, type }, null, 2))
cpSync('out', join(app, 'out'), { recursive: true })
const native = 'node_modules/@napi-rs/canvas-win32-' + arch + '-msvc'
for (const [key, pkg] of Object.entries(lock)) {
  if (!key || pkg.dev || pkg.os && !pkg.os.includes('win32') || pkg.cpu && !pkg.cpu.includes(arch)) continue
  assert.ok(key.startsWith('node_modules/') && !key.split('/').includes('..'))
  const target = join(app, key)
  if (key === native) {
    mkdirSync(target, { recursive: true })
    run('tar', ['-xzf', artifact(pkg.resolved, pkg.integrity), '--strip-components=1', '-C', target])
  } else {
    cpSync(key, target, { recursive: true, filter: src => !src.endsWith('/node_modules') && !src.endsWith('/.DS_Store') })
  }
  assert.equal(json(join(target, 'package.json')).version, pkg.version, key)
}
const nativeFile = 'resources/app/' + native + '/skia.win32-' + arch + '-msvc.node'
const tree = paths(payload)
const order = tree.sort((a, b) => b.path.length - a.path.length)
const commands = order.map(({ path, dir }) => {
  assert.ok(!/["$\r\n]/.test(path))
  return (dir ? 'RMDir' : 'Delete') + ' "$INSTDIR\\' + path.replaceAll('/', '\\') + '"'
})
writeFileSync(join(stage, 'files.nsh'), commands.join('\n') + '\n')
copyFileSync('scripts/m5/windows-installer.nsi', join(stage, 'setup.nsi'))
const installer = checkOnly ? resolve(candidate) : join(stage, 'Chutu-setup.exe')
console.log('NSIS', arch, stage)
if (!checkOnly) run('makensis', ['-V2', '-DARCH=' + arch, '-DVERSION=' + version, 'setup.nsi'])

function inspect(file, folder, candidateBuild) {
  pe(file, 0x14c) // NSIS bootstrapper is x86, regardless of the actual app CPU.
  const dest = join(stage, folder)
  run(seven, ['x', '-y', '-bso0', '-o' + dest, file], process.cwd())
  // 7-Zip labels an NSIS variable used as the stage directory "$_21_".
  const roots = [dest, ...readdirSync(dest).map(dir => join(dest, dir))]
    .filter(dir => existsSync(join(dir, 'Chutu.exe')))
  assert.equal(roots.length, 1, '需要唯一的应用目录')
  const [root] = roots
  const packed = join(root, 'resources/app')
  const manifest = json(join(packed, 'package.json'))
  assert.equal(manifest.version, candidateBuild ? version : '1.0.0')
  assert.equal(manifest.name, name)
  assert.equal(manifest.main, main)
  assert.ok(readFileSync(join(packed, main), 'utf8').includes('lumina-ai-design-studio'))
  const runtime = readFileSync(join(root, 'version'), 'utf8').trim()
  assert.equal(runtime, candidateBuild ? electron : '33.4.11')
  const inventory = files(root)
  assert.deepEqual(inventory.filter(n => n.endsWith('.node')), [nativeFile])
  const libraries = inventory.filter(n => !n.includes('/') && n.endsWith('.dll'))
  assert.ok(libraries.includes('ffmpeg.dll') && libraries.includes('vulkan-1.dll'))
  for (const rel of ['Chutu.exe', ...libraries, nativeFile]) pe(join(root, rel), machine)
  const canvas = json(join(packed, native, 'package.json')).version
  assert.equal(canvas, lock[native].version)
  if (candidateBuild) {
    assert.deepEqual(inventory, files(payload))
    for (const { dir, path } of tree) if (!dir) assert.equal(sha(join(root, path)), sha(join(payload, path)), path)
    for (const path of files('out')) assert.equal(sha(join(packed, 'out', path)), sha(join('out', path)), path)
    for (const worker of ['thumbnail', 'photo-edit', 'poster-region', 'retouch']) {
      assert.ok(inventory.some(n => n.startsWith('resources/app/out/main/' + worker + '-worker-')), worker)
    }
    for (const suffix of ['.onnx', '.wasm', '/preload.cjs', 'renderer/index.html', '/YuNet-LICENSE.txt']) {
      assert.ok(inventory.some(n => n.endsWith(suffix)), suffix)
    }
  }
  return { file: basename(file), sha256: sha(file), version: manifest.version, runtime, arch, canvas, nativeSha256: sha(join(root, nativeFile)) }
}
const baseline = inspect(original, 'baseline', false)
const result = inspect(installer, 'candidate', true)
assert.equal(result.nativeSha256, baseline.nativeSha256)
result.file = basename(candidate)
const report = { baseline, candidate: result, checkedPayloadFiles: tree.filter(e => !e.dir).length, windowsExecution: false }
const reportPath = join(release, 'windows-' + arch + '-checks.json')
if (checkOnly) assert.deepEqual(report, json(reportPath))
else {
  mkdirSync(release, { recursive: true })
  copyFileSync(installer, candidate, constants.COPYFILE_EXCL)
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
}
rmSync(stage, { recursive: true, force: true })
console.log(JSON.stringify(report))
