// Isolate profile, downloaded files and loopback port from a running copy of 出图.
// Never point this harness at the user's library or at the configured MCP server.
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright-core'
import electron from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

export async function until(check, label) {
  const end = Date.now() + 12000
  do {
    const value = await check()
    if (value) return value
    await delay(60)
  } while (Date.now() < end)
  throw new Error('等待超时 ' + label)
}

export async function testStudio() {
  const base = resolve('release/m5')
  await mkdir(base, { recursive: true })
  const run = await mkdtemp(join(base, 'flow-'))
  console.log('M5', run)
  const profile = join(run, 'profile')
  await mkdir(profile)
  const server = createServer()
  await new Promise((done, fail) => server.on('error', fail).listen(0, '127.0.0.1', done))
  const port = server.address().port
  await new Promise(done => server.close(done))
  assert.notEqual(port, 38473)
  await cp('out', join(run, 'out'), { recursive: true })
  const main = join(run, 'out/main/main.js')
  const source = await readFile(main, 'utf8')
  const fixedProfile = 'app.setPath("userData", join(app.getPath("appData"), "lumina-ai-design-studio"));'
  assert.equal(source.split(fixedProfile).length, 2)
  assert.equal(source.split('port = 38473').length, 2)
  await writeFile(main, source.replace(fixedProfile, () =>
    'app.setPath("userData", ' + JSON.stringify(profile) + ');app.setPath("downloads", ' + JSON.stringify(run) + ');'
  ).replace('port = 38473', 'port = ' + port))
  await writeFile(join(run, 'package.json'), JSON.stringify({ name: 'chutu-acceptance', type: 'module', main: 'out/main/main.js' }))
  let app, page, client
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  async function open() {
    const { ELECTRON_RENDERER_URL: _dev, ...env } = process.env
    app = await _electron.launch({ executablePath: electron, args: [run, '--user-data-dir=' + profile], env, timeout: 25000 })
    page = await app.firstWindow()
    page.setDefaultTimeout(9000)
    page.on('pageerror', e => console.error(e.message))
    await page.waitForFunction(() => !!window.studio?.getMcpStatus)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1480, 946))
    const status = () => page.evaluate(() => window.studio.getMcpStatus())
    if (!(await status()).running) {
      await click('Agent 接入（MCP）')
      await click('启动服务')
      await button('停止服务').waitFor()
      await click('完成')
    }
    const { url, running, error } = await status()
    assert.equal(running, true, error)
    assert.equal(url, 'http://127.0.0.1:' + port + '/mcp')
    const { token } = JSON.parse(await readFile(join(profile, 'mcp-settings.json'), 'utf8'))
    client = new Client({ name: 'chutu-m5-acceptance', version: '1.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' }
    }))
    return page
  }
  async function close() {
    try { await client?.close() } finally { await app?.close() }
    app = page = client = undefined
  }
  async function rpc(name, args = {}) {
    const response = await client.callTool({ name, arguments: args })
    assert.ok(!response.isError, name + ' ' + JSON.stringify(response.content[0].text)?.slice(0, 280))
    if (name === 'preview_design') {
      assert.equal(response.content[0].mimeType, 'image/png')
      return Buffer.from(response.content[0].data, 'base64')
    }
    return response.structuredContent
  }
  async function shot(name) {
    if (!page || page.isClosed()) return
    await page.mouse.move(26, 688)
    await delay(400)
    await page.screenshot({ path: join(run, name + '.png'), scale: 'css' })
  }
  return { run, rpc, open, close, shot, button, click }
}
