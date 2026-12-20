// Run after npm ci and npm run build. Local ad-hoc signature, never published.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { architecture, baseline, candidate, platform, removeStage, run, sha, stage, version, withVolume } from './mac-dmg.mjs'

assert.ok(existsSync('out/main/main.js'), '请先运行 npm run build')
assert.ok(!existsSync(candidate), '已存在同名候选包，请先归档')
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const lock = json('package-lock.json').packages
const electronVersion = lock['node_modules/electron'].version
assert.equal(json('node_modules/electron/package.json').version, electronVersion)

function artifact(name, url, digest, cachePaths = []) {
  const dirs = [process.env.CHUTU_MAC_CACHE, ...cachePaths, stage].filter(Boolean)
  const file = dirs.map(dir => join(dir, name)).find(existsSync) ?? join(stage, name)
  if (!existsSync(file)) run('curl', '-fsSL', '--proto', '=https', '--retry', '2', '--max-time', '240', '-o', file, url)
  const actual = digest.startsWith('sha512-')
    ? 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64')
    : sha(file)
  assert.equal(actual, digest, name)
  return file
}

const cache = join(homedir(), 'Library/Caches/electron')
const runtime = `electron-v${electronVersion}-darwin-${platform}.zip`
const zip = artifact(runtime, `https://github.com/electron/electron/releases/download/v${electronVersion}/${runtime}`,
  json('node_modules/electron/checksums.json')[runtime], existsSync(cache) ? readdirSync(cache).map(dir => join(cache, dir)) : [])
const dist = join(stage, 'runtime')
run('ditto', '-x', '-k', zip, dist)
const volume = join(stage, 'install')
mkdirSync(volume)
const app = join(volume, '出图.app')
const contents = join(app, 'Contents')
const resources = join(contents, 'Resources')
const payload = join(resources, 'app')
const exe = join(contents, 'MacOS/Chutu')
renameSync(join(dist, 'Electron.app'), app)
renameSync(join(contents, 'MacOS/Electron'), exe)
renameSync(join(resources, 'default_app.asar'), join(dist, 'default_app.asar'))
assert.equal(run('lipo', '-archs', exe), architecture)
withVolume(baseline, original => copyFileSync(join(original, 'Contents/Resources/Chutu.icns'), join(resources, 'Chutu.icns')))
const notices = join(resources, 'ThirdPartyNotices')
mkdirSync(notices)
copyFileSync(join(dist, 'LICENSE'), join(notices, 'Electron-LICENSE.txt'))
copyFileSync(join(dist, 'LICENSES.chromium.html'), join(notices, 'Chromium-LICENSES.html'))
copyFileSync('electron/assets/yunet/LICENSE', join(notices, 'YuNet-LICENSE.txt'))
for (const [key, value] of Object.entries({
  CFBundleDisplayName: '出图', CFBundleExecutable: 'Chutu', CFBundleName: 'Chutu',
  CFBundleIdentifier: 'com.lumina.aidesignstudio', CFBundleIconFile: 'Chutu.icns',
  CFBundleShortVersionString: version.split('-')[0], CFBundleVersion: version.replace('-rc.', 'fc')
})) run('plutil', '-replace', key, '-string', value, join(contents, 'Info.plist'))

const { name, productName, description, main, type } = json('package.json')
mkdirSync(payload)
writeFileSync(join(payload, 'package.json'), JSON.stringify({ name, productName, version, description, main, type }, null, 2))
cpSync('out', join(payload, 'out'), { recursive: true })
// Install only production modules. Nested dependencies are copied at the exact
// paths in the lock file, without accidental cross-platform native binaries.
for (const [path, pkg] of Object.entries(lock)) {
  if (!path || pkg.dev || pkg.os || pkg.cpu) continue
  assert.ok(path.startsWith('node_modules/') && !path.split('/').includes('..'))
  assert.equal(json(join(path, 'package.json')).version, pkg.version, path)
  cpSync(path, join(payload, path), { recursive: true, filter: file => !file.endsWith('/node_modules') })
}
const native = 'node_modules/@napi-rs/canvas-darwin-' + platform
const record = lock[native]
const dest = join(payload, native)
if (existsSync(native)) {
  assert.equal(json(join(native, 'package.json')).version, record.version)
  cpSync(native, dest, { recursive: true })
} else {
  const tar = artifact(record.resolved.split('/').at(-1), record.resolved, record.integrity)
  mkdirSync(dest, { recursive: true })
  run('tar', '-xzf', tar, '--strip-components=1', '-C', dest)
}
const module = join(dest, 'skia.darwin-' + platform + '.node')
assert.equal(run('lipo', '-archs', module), architecture)
run('codesign', '--force', '--sign', '-', module)
run('codesign', '--force', '--deep', '--sign', '-', app)
run('codesign', '--verify', '--deep', '--strict', app)
symlinkSync('/Applications', join(volume, 'Applications'))
const dmg = join(stage, 'candidate.dmg')
run('hdiutil', 'create', '-fs', 'HFS+', '-format', 'UDZO', '-volname', '出图 ' + version, '-srcfolder', volume, dmg)
run('hdiutil', 'verify', dmg)
mkdirSync('release/m5', { recursive: true })
copyFileSync(dmg, candidate, constants.COPYFILE_EXCL)
console.log(JSON.stringify({ candidate, architecture, electronVersion, canvas: record.version, sha256: sha(candidate) }))
removeStage()
