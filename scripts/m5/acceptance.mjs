import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { loadImage } from '@napi-rs/canvas'
import { testStudio, until } from './studio.mjs'
import { backdrop, names, newPrice, portrait, price, square } from './posters.mjs'

const { run, open, close, rpc, button, click, shot } = await testStudio()
const context = () => rpc('get_editor_context')
const get = ({ designId }) => rpc('get_design', { designId })
const ref = ({ designId, revision }) => ({ designId, expectedRevision: revision })
const textOf = (doc, id) => doc.textLayers.find(t => t.id === id)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const report = { host: process.platform, arch: process.arch, exports: [] }
async function edit(design, operations, requestId) {
  const result = await rpc('edit_design', { ...ref(design), operations, requestId })
  assert.equal(result.applied, true, requestId)
  assert.equal(result.design.designId, design.designId)
  return result.design
}

async function deliver(item, key, height, restart = false) {
  const input = { ...ref(item), name: key, format: 'png', size: 'current', requestId: key + (restart ? '-again' : '-export') }
  const proof = await rpc('preview_design', ref(item))
  await loadImage(proof)
  const file = await rpc('export_design', input)
  assert.deepEqual(await rpc('export_design', input), file)
  assert.ok(file.path.startsWith(join(run, '出图')))
  const bytes = await readFile(file.path)
  const image = await loadImage(bytes)
  assert.deepEqual([image.width, image.height], [1080, height])
  assert.equal(file.revision, item.revision)
  const dest = join(run, key + '.png')
  if (restart) assert.deepEqual(sha(bytes), sha(await readFile(dest)))
  else {
    await writeFile(dest, bytes)
    report.exports.push({ key, width: image.width, height: image.height, revision: file.revision, sha256: sha(bytes) })
  }
  console.log(key, file.revision, image.width, image.height, sha(bytes).slice(0, 16))
}

async function vertical(finalB) {
  const { design: copy } = await rpc('duplicate_design', { ...ref(finalB.design), name: names[3], x: 1071, y: 0, requestId: 'copy-latest' })
  const duplicate = (await get(copy)).document
  assert.deepEqual(duplicate.textLayers, finalB.document.textLayers)
  assert.deepEqual(duplicate.subject, finalB.document.subject)
  const d = await edit(copy, portrait(duplicate), 'portrait')
  const portraitDoc = (await get(d)).document
  assert.equal(textOf(portraitDoc, 'price').text, textOf(finalB.document, 'price').text)
  assert.deepEqual(portraitDoc.background, finalB.document.background)
  assert.deepEqual((await get(finalB.design)).document, finalB.document)
  return { d, portraitDoc }
}

// In the interactive run the operator chooses the amount. Only returning
// to the canvas after saving it hands control back to the MCP client.
async function manualHandoff(b) {
  const smoke = process.argv.includes('--manual-smoke')
  const input = page.locator('textarea[name=text]')
  await input.selectText()
  console.log('请修改 B 的价格，点「应用文字」，然后返回画布。保留原价返回或关窗可结束演示。')
  if (smoke) {
    await input.fill('¥1,299')
    await click('应用文字')
    await button('¥1,299').waitFor()
    await click('返回画布')
  }
  const closed = page.waitForEvent('close', { timeout: 0 })
  const back = page.locator('.design-workbench').waitFor({ state: 'detached', timeout: 0 })
  await Promise.race([closed, back])
  if (page.isClosed()) return
  const saved = await until(async () => {
    const state = await get(b)
    return !state.busy && state
  }, '保存完成')
  const amount = textOf(saved.document, 'price')?.text
  if (smoke) assert.equal(amount, '¥1,299')
  if (!amount || amount === price) return
  const { d } = await vertical(saved)
  await page.keyboard.press('0')
  await deliver(saved.design, 'B', 1080)
  await deliver(d, 'D', 1620)
  console.log('方版和竖版已导出至', run, '可继续编辑，关窗后结束本次演示。')
  if (!smoke) await closed
}

let page
async function exercise() {
  page = await open()
  const { canvas: { id: canvasId } } = await until(async () => (await context()).canvas && context(), '当前画布')
  await rpc('rename_canvas', { canvasId, name: '随身相机 · 三稿提案' })
  const importFile = file => rpc('import_local_image', { canvasId, filePath: resolve(file) })
  const photo = await importFile('docs/m5/assets/sony-a5000.png')
  const logo = await importFile('src/assets/chutu-logo.png')
  for (const [i, item] of [photo, logo].entries()) {
    await rpc('move_artwork', { artworkId: item.artworkId, x: -535, y: i * 252 })
  }
  await page.keyboard.press('0')
  const source = item => page.locator('article[data-artwork="' + item.artworkId + '"]')
  await source(photo).click()
  await source(logo).click({ modifiers: ['Shift'] })
  const selected = await until(async () => {
    const { selectedArtworks: items } = await context()
    return items.length === 2 && items
  }, '商品和 Logo')
  const pick = item => selected.find(i => i.artworkId === item.artworkId)
  const mark = pick(logo)
  const versionId = pick(photo).currentVersionId
  assert.ok(mark.currentVersionId && versionId)
  const cards = []
  for (const [i, name] of names.slice(0, 3).entries()) {
    const input = { canvasId, artworkId: photo.artworkId, name, versionId, requestId: 'create-' + i, x: i * 357, y: 0 }
    const { design } = await rpc('create_design', input)
    assert.equal((await rpc('create_design', input)).design.designId, design.designId)
    const item = await edit(design, square(i, mark), 'layout-' + i)
    const { document } = await get(item)
    assert.equal(document.imageLayers[0].versionId, mark.currentVersionId)
    assert.equal(textOf(document, 'price').text, price)
    assert.equal(item.sourceVersionId, versionId)
    cards.push(item)
  }
  const [a, b, c] = cards
  const card = item => page.locator('article[data-design="' + item.designId + '"]')
  await click('查看 3 份新设计稿')
  for (const d of cards) await card(d).locator('img').waitFor()
  await page.keyboard.press('Escape')
  await shot('01-three')
  await deliver(a, 'A', 1080)
  await deliver(b, 'B-initial', 1080)
  await deliver(c, 'C', 1080)
  const snapshots = await Promise.all([a, c].map(get))
  await card(b).dblclick()
  await button('手动接管').waitFor()
  const select = name => page.locator('.editor-layer-stack').getByRole('button', { name, exact: true }).click()
  const before = (await get(b)).document
  await select(price)
  if (process.argv.includes('--manual') || process.argv.includes('--manual-smoke')) return manualHandoff(b)
  await click('手动接管')
  const input = page.locator('textarea[name=text]')
  await input.fill(newPrice)
  await until(async () => (await context()).designTarget?.manualTakeover, '手动接管')
  await click('恢复 AI 编辑')
  await until(async () => {
    const target = (await context()).designTarget
    return target?.designId === b.designId && !target.manualTakeover && target.pendingLayerId === 'text:price'
  }, '正在输入价格')
  const bg = await edit(b, [backdrop], 'background')
  assert.equal(await input.inputValue(), newPrice)
  await click('应用文字')
  await button(newPrice).waitFor()
  const changed = await until(async () => {
    const state = await get(b)
    return state.design.revision > bg.revision && !state.busy && state
  }, '价格已保存')
  assert.deepEqual(changed.document.background, backdrop.background)
  assert.equal(textOf(changed.document, 'price').text, newPrice)
  assert.deepEqual(changed.document.textLayers, before.textLayers.map(t => t.id === 'price' ? { ...t, text: newPrice } : t))
  await shot('02-price')
  await click('主体')
  await page.locator('[data-transform-rotate]').waitFor()
  const frame = await page.locator('[aria-label^=海报画布]').boundingBox()
  const x = frame.x + frame.width * .5, y = frame.y + frame.height * .5
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + frame.width * .019, y + frame.height * .013, { steps: 9 })
  await page.mouse.up()
  const moved = await until(async () => {
    const state = await get(b)
    return !state.busy && state.document.subject.x !== before.subject.x && state
  }, '桌面拖动主体')
  assert.deepEqual(moved.document.background, backdrop.background)
  assert.equal(textOf(moved.document, 'price').text, newPrice)
  const title = textOf(moved.document, 'title')
  await select(title.text)
  const selection = await until(async () => {
    const target = (await context()).designTarget
    return target?.activeLayerId === 'text:title' && !target.busy && target
  }, '选中标题')
  assert.equal(selection.designId, b.designId)
  const raised = { ...title, y: title.y - 20 }
  const revision = await edit(selection, [{ op: 'upsert_text', layer: raised }], 'title-up')
  const after = (await get(b)).document
  assert.deepEqual(after, { ...moved.document, revision: revision.revision, textLayers: moved.document.textLayers.map(t => t.id === title.id ? raised : t) })
  await click('撤销')
  await until(async () => textOf((await get(b)).document, 'title').y === title.y, '撤销上移')
  const undone = (await get(b)).document
  assert.deepEqual(undone, { ...moved.document, revision: undone.revision })
  await click('重做')
  const finalB = await until(async () => {
    const state = await get(b)
    return textOf(state.document, 'title').y === raised.y && !state.busy && state
  }, '重做上移')
  assert.deepEqual(finalB.document, { ...after, revision: finalB.design.revision })
  const { history } = await rpc('get_design_history', { designId: b.designId })
  report.history = history.entries.map(t => t.actor)
  assert.deepEqual(report.history.slice(-4), ['ai', 'user', 'user', 'ai'])
  await click('返回画布')
  const { d, portraitDoc } = await vertical(finalB)
  assert.equal(textOf(portraitDoc, 'price').text, newPrice)
  assert.equal(portraitDoc.backgroundFrame, undefined)
  assert.deepEqual(await Promise.all([a, c].map(get)), snapshots)
  await page.keyboard.press('Escape')
  await page.keyboard.press('0')
  await card(d).locator('img').waitFor()
  await shot('03-portrait')
  await deliver(finalB.design, 'B', 1080)
  await deliver(d, 'D', 1620)
  report.subject = [before.subject, moved.document.subject].map(({x, y}) => ({ x, y }))
  report.price = [price, newPrice]
  report.titleY = [title.y, raised.y]
  await close()
  page = await open()
  const { total } = await rpc('list_designs', { canvasId })
  assert.equal(total, 4)
  assert.deepEqual((await get(b)).document, finalB.document)
  assert.deepEqual((await get(d)).document, portraitDoc)
  for (const [item, name] of [[a, 'A'], [finalB.design, 'B'], [c, 'C'], [d, 'D']]) {
    await deliver(item, name, name === 'D' ? 1620 : 1080, true)
  }
  report.reopenedIdentical = true
  await writeFile(join(run, 'result.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('M5 passed', run)
}

try {
  await exercise()
} catch (error) {
  await shot('failure').catch(() => {})
  console.error(error.stack?.slice(0, 1340))
  process.exitCode = 1
} finally { await close() }
