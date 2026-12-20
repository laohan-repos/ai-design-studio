import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const version = '1.1.0-rc.1'
export const platform = process.argv[2]
assert.equal(process.platform, 'darwin')
assert.ok(['arm64', 'x64'].includes(platform), '请指定 arm64 或 x64')
export const architecture = platform === 'arm64' ? 'arm64' : 'x86_64'
export const baseline = `release/出图-1.0.0-${platform}.dmg`
export const candidate = `release/m5/出图-${version}-${platform}.dmg`
export const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
export const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 8 << 20 }).trim()
export const stage = mkdtempSync(join(tmpdir(), 'chutu-m5-' + platform + '-'))
export function removeStage() {
  if (!process.env.CHUTU_KEEP_TEMP) rmSync(stage, { recursive: true })
}

// Only remount the known local release and the candidate for this target.
export function withVolume(file, callback) {
  assert.ok(file === baseline || file === candidate)
  if (file === baseline) {
    assert.equal(sha(file), platform === 'arm64'
      ? 'fbf963279dd1954efb5c8a42071df526c972c47293a572e52edfbdbdd7119f7a'
      : '8a1d6f0f1bf7eb68f28651b036fabe75a321f6db1fc3a49e6c813fbbc88847f0')
  }
  const mount = mkdtempSync(join(stage, 'volume-'))
  run('hdiutil', 'verify', file)
  run('hdiutil', 'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, file)
  try {
    callback(join(mount, '出图.app'))
  } finally {
    run('hdiutil', 'detach', mount)
  }
}
