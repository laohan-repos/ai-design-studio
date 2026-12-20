import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createStudioMcpTools } from '../electron/mcp-tools'
import { describeEditorContext } from '../electron/editor-context'
import { desktopEdit, resolveCandidate, type DesignTools } from '../electron/design-editing'
import type { DesignCandidate } from '../src/lib/design-candidates'
import { PosterService } from '../electron/poster-service'
import type { Database } from '../electron/sqlite'
import type { PhotoEdits } from '../electron/photo-edits'
import type { EditorSelection } from '../src/lib/photo-edits'
import type { DesignSummary } from '../src/lib/design'
import type { PosterContent } from '../src/lib/poster'
import { testDatabase } from './test-database'

const canvasId = 'default-canvas'
const create = { canvasId, artworkId: 'product', name: 'A', requestId: 'create-A' }
type Args = Record<string, unknown>
type Receipt = { design: DesignSummary; applied?: boolean; candidate?: DesignCandidate }

async function setup(t: TestContext) {
  const { root, open } = await testDatabase(t)
  const selection: EditorSelection = { canvasId, selectedArtworkIds: ['product', 'logo'] }
  const created: string[] = []
  const changed: string[] = []
  const busy = { check: (id: string) => id === selection.editingDesignId && Boolean(selection.designBusy) }
  async function connect() {
    const db = await open()
    const unavailable = (): never => { throw new Error('Unexpected request outside design tools') }
    const editor = new PosterService(db.designs, root, poster => changed.push(poster.artworkId))
    const tools: DesignTools = {
      editor, created: design => created.push(design.designId), isBusy: id => busy.check(id),
      selection: id => id === selection.editingDesignId ? selection : undefined
    }
    const factory = createStudioMcpTools(db, unavailable, () => {}, new PosterService(db, root, () => {}),
      { retouch: unavailable, applyVersion: unavailable },
      { photoEdits: {} as PhotoEdits, editorContext: () => describeEditorContext(db, selection) },
      input => db.changeArtworkGroups(input), tools)

    async function client() {
      const server = factory()
      const agent = new Client({ name: 'design-agent', version: '1' })
      const [a, b] = InMemoryTransport.createLinkedPair()
      t.after(async () => { await agent.close(); await server.close() })
      await server.connect(b)
      await agent.connect(a)
      const raw = (name: string, args: Args) => agent.callTool({ name, arguments: args })
      async function call<T = Receipt>(name: string, args: Args = {}) {
        const response = await raw(name, args)
        assert.ok(!response.isError, JSON.stringify(response.content))
        return response.structuredContent as T
      }
      async function fails(name: string, args: Args, code?: string) {
        const response = await raw(name, args)
        assert.equal(response.isError, true)
        const details = response.structuredContent as Args
        if (code) assert.equal(details.code, code)
        return details
      }
      return { call, fails, raw, agent }
    }
    return { ...(await client()), db, editor, client, tools }
  }
  const studio = await connect()
  await studio.db.saveArtworks(selection.selectedArtworkIds.map((id, index) => {
    const image = createCanvas(80, 80)
    const ctx = image.getContext('2d')
    ctx.fillStyle = index ? 'blue' : 'red'
    ctx.fillRect(0, 0, 80, 80)
    return { id, canvasId, src: image.toDataURL('image/png'), prompt: id, x: index * 400, y: 0, width: 320, createdAt: index + 1 }
  }))
  return { ...studio, root, selection, created, changed, busy, connect }
}

test('MCP builds three proposals, continues from desktop edits on B, then previews and exports only B', async t => {
  const { agent, call, raw, fails, selection, editor, db, created } = await setup(t)
  const available = (await agent.listTools()).tools.map(tool => tool.name)
  for (const command of ['create', 'duplicate', 'get', 'edit', 'preview', 'export']) assert.ok(available.includes(command + '_design'))
  const context = () => call<ReturnType<typeof describeEditorContext>>('get_editor_context')
  assert.deepEqual((await context()).selectedArtworks.map(item => item.artworkId), ['product', 'logo'])
  await fails('create_design', { ...create, canvasId: 'wrong' })
  const { design: a } = await call('create_design', create)
  const title = { id: 'title', text: 'Desk lamp', x: 8, y: 30, width: 160, fontSize: 14, color: '#282828', weight: 'bold', align: 'left', visible: true }
  const price = { ...title, id: 'price', text: '79', y: 172 }
  await call('edit_design', { designId: a.designId, requestId: 'compose', expectedRevision: 1, operations: [
    { op: 'set_size', width: 180, height: 200 },
    { op: 'add_image', artworkId: 'logo', layerId: 'brand' },
    { op: 'upsert_text', layer: title }, { op: 'upsert_text', layer: price }
  ] })
  const copy = (name: string) => call('duplicate_design', { designId: a.designId, expectedRevision: 2, requestId: 'copy-' + name, name })
  const { design: b } = await copy('B')
  const { design: c } = await copy('C')
  const { designId } = b
  assert.deepEqual(created, [a.designId, designId, c.designId])
  assert.deepEqual((await call<{ designs: DesignSummary[] }>('list_designs', { canvasId })).designs.map(d => d.designId).sort(), [...created].sort())
  assert.equal(db.getPoster('product'), undefined)

  selection.selectedDesignIds = [designId]
  assert.equal((await context()).designTarget, null)
  selection.selectedArtworkIds = []
  assert.equal((await context()).designTarget?.designId, designId)
  selection.editingDesignId = designId
  selection.activeLayerId = 'text:title'
  const edit = { designId, expectedRevision: 1, requestId: 'move', operations: [{ op: 'upsert_text', layer: { ...title, y: 10 } }] }
  selection.designBusy = true
  assert.equal((await context()).designTarget?.busy, true)
  await fails('edit_design', edit, 'DESIGN_BUSY')
  const locked = await fails('delete_canvas', { canvasId, designCount: 3, confirm: true }, 'DESIGN_BUSY')
  assert.equal(locked.designId, designId)
  assert.equal(db.designs.count(canvasId), 3)
  await editor.edit({ artworkId: designId, revision: 1, operations: [
    { op: 'set_subject', subject: { x: 18 } }, { op: 'upsert_text', layer: { ...price, text: '59' } }
  ] })
  selection.designBusy = false
  const latest = await call<Receipt & { document: PosterContent }>('get_design', { designId })
  assert.equal(latest.document.textLayers[1].text, '59')
  assert.equal((await context()).designTarget?.activeLayerId, 'text:title')
  assert.equal((await context()).target, null)
  // The title did not change while the user edited the price and subject.
  const moved = await call('edit_design', edit)
  assert.equal(moved.applied, true)
  assert.equal(moved.candidate, undefined)
  assert.equal(moved.design.revision, 3)
  assert.equal(editor.get(designId).subject.x, 18)
  assert.equal(editor.get(designId).textLayers[1].text, '59')
  assert.equal(editor.get(designId).textLayers[0].y, 10)
  assert.equal(editor.get(a.designId).textLayers[1].text, '79')
  assert.equal(editor.get(c.designId).textLayers[0].y, 30)
  const { history } = await call<{ history: { cursor: number; designId: string } }>('get_design_history', { designId })
  assert.equal(history.cursor, 2)
  assert.equal(history.designId, designId)
  const jump = (step: Args, expectedRevision: number) => call('navigate_design_history',
    { designId, expectedRevision, requestId: 'step-' + expectedRevision, ...step })
  await jump({ action: 'undo' }, 3)
  assert.equal(editor.get(designId).textLayers[0].y, 30)
  assert.equal(editor.get(designId).textLayers[1].text, '59')
  await jump({ action: 'redo' }, 4)
  assert.equal(editor.get(designId).textLayers[0].y, 10)
  await jump({ cursor: 1 }, 5)
  await jump({ cursor: 2 }, 6)
  const target = { designId, expectedRevision: 7 }
  const preview = await raw('preview_design', target)
  assert.equal((preview.structuredContent as Args).designId, designId)
  assert.equal((preview.content as { type: string }[])[0].type, 'image')
  const file = await call<{ designId: string; path: string; revision: number }>('export_design', { ...target, requestId: 'export' })
  assert.equal(file.designId, designId)
  assert.equal(file.revision, 7)
  const image = await loadImage(await readFile(file.path))
  assert.deepEqual([image.width, image.height], [180, 200])
  const group = await call<{ groupId: string }>('create_artwork_group', { canvasId, name: 'Shortlist' })
  await call('assign_artworks_to_group', { canvasId, groupId: group.groupId, designIds: [designId] })
  const shortlist = await call<{ designs: DesignSummary[] }>('list_designs', { canvasId, groupId: group.groupId })
  assert.deepEqual(shortlist.designs.map(d => d.designId), [designId])
  const ungrouped = await call<{ designs: DesignSummary[]; total: number; nextOffset: number }>('list_designs',
    { canvasId, groupId: null, limit: 1 })
  assert.equal(ungrouped.total, 2)
  assert.equal(ungrouped.nextOffset, 1)
  assert.equal(ungrouped.designs.length, 1)
  assert.notEqual(ungrouped.designs[0].designId, designId)
})

test('repeated design requests across MCP connections and restarts return receipts without duplicating cards, edits or files', async t => {
  const { call, client, fails, created, changed, db, connect, root } = await setup(t)
  const other = await client()
  const [a, b] = await Promise.all([call('create_design', create), other.call('create_design', create)])
  assert.deepEqual(a, b)
  assert.equal(created.length, 1)
  const { designId } = a.design
  const edit = { designId, expectedRevision: 1, requestId: 'edit', operations: [{ op: 'set_size', width: 128, height: 120 }] }
  await fails('edit_design', { ...edit, requestId: create.requestId }, 'REQUEST_CONFLICT')
  const [first, second] = await Promise.all([call('edit_design', edit), other.call('edit_design', edit)])
  assert.deepEqual(first, second)
  assert.deepEqual(changed, [designId])
  await fails('edit_design', { ...edit, operations: [{ op: 'set_subject', subject: { x: 5 } }] }, 'REQUEST_CONFLICT')
  const output = { designId, expectedRevision: 2, format: 'jpeg', requestId: 'export' }
  const file = await call('export_design', output)
  db.close()
  const next = await connect()
  assert.deepEqual(await next.call('create_design', create), a)
  assert.deepEqual(await next.call('edit_design', edit), first)
  assert.deepEqual(await next.call('export_design', output), file)
  assert.equal((await readdir(root)).filter(name => name.endsWith('.jpg')).length, 1)
  assert.deepEqual(created, [designId])
  assert.deepEqual(changed, [designId])
  await next.db.designs.delete(designId, 2)
  await next.fails('create_design', create, 'REQUEST_CONFLICT')
  await next.fails('get_design', { designId }, 'DESIGN_NOT_FOUND')
  assert.equal(next.db.designs.count(canvasId), 0)
})

test('competing MCP clients cannot commit the same base revision twice, even while a layer is decoding', async t => {
  const { call, raw, editor, client, changed } = await setup(t)
  const other = await client()
  const { design: { designId } } = await call('create_design', create)
  const edit = { designId, expectedRevision: 1, operations: [{ op: 'add_image', artworkId: 'logo', layerId: 'brand' }] }
  const attempts = await Promise.all([
    raw('edit_design', { ...edit, requestId: 'first' }),
    other.raw('edit_design', { ...edit, requestId: 'second' })
  ])
  const receipts = attempts.map(response => response.structuredContent as Receipt)
  assert.equal(receipts.filter(r => r.applied).length, 1)
  const alternative = receipts.find(r => !r.applied)
  assert.equal(alternative?.candidate?.revision, 2)
  assert.deepEqual(alternative?.candidate?.layerIds, ['image:brand'])
  assert.deepEqual(changed, [designId])
  assert.equal(editor.get(designId).imageLayers.length, 1)
})

test('interrupted export bookkeeping never creates a second file when a client retries after restart', async t => {
  const { call, db, root, connect } = await setup(t)
  const { design: { designId } } = await call('create_design', create)
  const output = { designId, expectedRevision: 1, requestId: 'interrupted' }
  const sql = (db as unknown as { db: Database }).db
  sql.exec("CREATE TEMP TRIGGER interrupt BEFORE UPDATE ON design_requests BEGIN SELECT RAISE(ABORT,'no space'); END")
  const file = await call<{ path: string; warning: string }>('export_design', output)
  assert.ok(file.warning)
  assert.ok((await readFile(file.path)).length)
  db.close()
  const next = await connect()
  await next.fails('export_design', output, 'REQUEST_CONFLICT')
  assert.equal((await readdir(root)).filter(name => name.endsWith('.png')).length, 1)
})

test('a mid-operation desktop takeover rolls back MCP edits and prevents stale copies and exports', async t => {
  const { call, fails, editor, busy, changed, root } = await setup(t)
  const { design: { designId } } = await call('create_design', create)
  const target = { designId, expectedRevision: 1 }
  const edit = { ...target, requestId: 'edit', operations: [{ op: 'set_size', width: 100, height: 150 }] }
  let checks = 0
  busy.check = () => ++checks === 2
  await fails('edit_design', edit, 'DESIGN_BUSY')
  assert.equal(editor.get(designId).revision, 1)
  assert.deepEqual(changed, [])
  busy.check = () => false
  await call('edit_design', edit)
  assert.equal(editor.get(designId).revision, 2)
  await fails('preview_design', target, 'REVISION_CONFLICT')
  await fails('duplicate_design', { ...target, requestId: 'dup', name: 'copy' }, 'REVISION_CONFLICT')
  await fails('export_design', { ...target, requestId: 'save' }, 'REVISION_CONFLICT')
  checks = 0
  busy.check = () => ++checks === 2
  await fails('export_design', { designId, expectedRevision: 2, requestId: 'fresh' }, 'DESIGN_BUSY')
  assert.equal((await readdir(root)).some(name => name.endsWith('.png')), false)
  busy.check = () => false
  await call('export_design', { designId, expectedRevision: 2, requestId: 'fresh' })
  assert.equal((await readdir(root)).filter(name => name.endsWith('.png')).length, 1)
})

const textLayer = (text: string, id = 'price') => ({ op: 'upsert_text', layer: {
  id, text, x: 100, y: 200, width: 450, fontSize: 64, color: '#252525', weight: 'bold', align: 'left', visible: true
} })

test('live user input permits unrelated edits and stages a durable, idempotent same-layer candidate', async t => {
  const { db, call, connect, editor, selection, tools } = await setup(t)
  const { design: { designId } } = await call('create_design', create)
  const frame = { artworkId: designId, revision: 1 }
  await desktopEdit(db.designs, editor, { ...frame, operations: [textLayer('79')] })
  Object.assign(selection, { editingDesignId: designId, editorRevision: 2, designBusy: true,
    pendingLayerId: 'text:price', activeLayerId: 'text:price', activeTool: 'text' })
  const state = (await call<ReturnType<typeof describeEditorContext>>('get_editor_context')).designTarget!
  assert.equal(state.activeLayer?.name, '79')
  assert.equal(state.pendingLayerId, 'text:price')
  assert.equal(state.exclusive, false)
  const target = { designId, expectedRevision: 2 }
  const moved = await call('edit_design', { ...target, requestId: 'title', operations: [textLayer('Sale', 'title')] })
  assert.equal(moved.applied, true)
  const ai = { ...target, requestId: 'change-price', operations: [textLayer('69')] }
  const receipt = await call('edit_design', ai)
  assert.equal(receipt.applied, false)
  assert.equal(receipt.design.revision, 3)
  assert.deepEqual(receipt.candidate?.layerIds, ['text:price'])
  const candidateId = receipt.candidate!.candidateId
  await assert.rejects(resolveCandidate(db.designs, tools, { designId, candidateId, revision: 3, action: 'apply' }))
  const saved = await desktopEdit(db.designs, editor, { ...frame, revision: 2, operations: [textLayer('59')] })
  assert.deepEqual(saved.textLayers.map(layer => layer.text), ['59', 'Sale'])
  selection.pendingLayerId = undefined
  selection.designBusy = false
  db.close()
  const next = await connect()
  assert.deepEqual(await next.call('edit_design', ai), receipt)
  const list = await next.call<{ candidates: DesignCandidate[] }>('list_design_candidates', { designId })
  assert.deepEqual(list.candidates, [receipt.candidate])
  const preview = await next.raw('preview_design_candidate', { designId, candidateId, expectedRevision: 4 })
  assert.equal((preview.content as { type: string }[])[0].type, 'image')
  assert.equal(next.editor.get(designId).revision, 4)
  assert.deepEqual(next.editor.getEditorHistory(designId).entries.map(step => step.actor), ['ai', 'user', 'ai', 'user'])
  await assert.rejects(resolveCandidate(next.db.designs, next.tools, { designId, candidateId, revision: 3, action: 'apply' }))
  await resolveCandidate(next.db.designs, next.tools, { designId, candidateId, revision: 4, action: 'apply' })
  assert.deepEqual(next.editor.get(designId).textLayers.map(layer => layer.text), ['69', 'Sale'])
  const { history } = await next.call<{ history: { entries: { actor?: string }[] } }>('get_design_history', { designId })
  assert.deepEqual(history.entries.map(step => step.actor), ['ai', 'user', 'ai', 'user', 'ai'])
  await next.editor.undo(designId, 5)
  assert.equal(next.editor.get(designId).textLayers[0].text, '59')
  assert.deepEqual(next.db.designs.listCandidates(designId), [])
})

test('a selection follows source coordinates across edits to other layers, and stale selections never auto-apply', async t => {
  const { call, selection, db, tools, editor } = await setup(t)
  const { design: { designId } } = await call('create_design', create)
  const mask = { include: [{ type: 'ellipse' as const, box: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 } }],
    exclude: [{ type: 'brush' as const, radius: 0.08, points: [{ x: 0.3, y: 0.4 }] }], feather: 0.02 }
  Object.assign(selection, { editingDesignId: designId, editorRevision: 1, activeLayerId: 'subject',
    activeTool: 'mask_ellipse', selection: mask, contextVersion: 8 })
  const context = () => call<ReturnType<typeof describeEditorContext>>('get_editor_context')
  const initial = await context()
  const selected = initial.designTarget!.selection!
  assert.equal(initial.contextVersion, 8)
  assert.equal(selected.artworkId, 'product')
  assert.equal(selected.versionId, initial.designTarget!.sourceVersionId)
  assert.equal(selected.coordinateSpace, 'normalized_source')
  assert.deepEqual(selected.mask, mask)
  const target = { designId, expectedRevision: 1 }
  await call('edit_design', { ...target, requestId: 'other', operations: [textLayer('79')] })
  assert.deepEqual((await context()).designTarget?.selection, selected)
  const apply = { ...target, expectedSelectionId: selected.selectionId,
    operations: [{ op: 'set_layer_mask', layerId: 'subject', base: { type: 'selection', selection: selected.mask } }] }
  selection.selection = { ...mask, feather: 0.06 }
  assert.notEqual((await context()).designTarget?.selection?.selectionId, selected.selectionId)
  const stale = await call('edit_design', { ...apply, requestId: 'stale-mask' })
  assert.equal(stale.applied, false)
  assert.equal(editor.get(designId).layerMasks?.subject, undefined)
  await resolveCandidate(db.designs, tools, { designId, candidateId: stale.candidate!.candidateId, revision: 2, action: 'discard' })
  selection.selection = mask
  const fresh = await call('edit_design', { ...apply, requestId: 'fresh-mask' })
  assert.equal(fresh.applied, true)
  assert.deepEqual(editor.get(designId).layerMasks?.subject?.base, { type: 'selection', selection: mask })
  assert.equal((await context()).designTarget?.selection, null)
  selection.editingDesignId = undefined
  selection.editingArtworkId = 'product'
  selection.activeLayerId = undefined
  assert.equal((await context()).target?.selection?.layerId, 'photo')
  selection.selection = undefined
  assert.equal((await context()).target?.selection, null)
})

test('a desktop layer submitted just after MCP wins the race, including pixels, without losing other AI edits', async t => {
  const { call, editor, db, tools } = await setup(t)
  const { design: { designId } } = await call('create_design', create)
  const source = editor.get(designId)
  const notified: string[] = []
  await call('edit_design', { designId, requestId: 'move', expectedRevision: 1,
    operations: [{ op: 'set_subject', subject: { x: 83 } }, textLayer('79')] })
  const saved = await desktopEdit(db.designs, editor, { artworkId: designId, revision: 1, layerId: 'subject',
    stroke: { type: 'eraser', radius: 0.05, opacity: 1, points: [{ x: 0.5, y: 0.5 }] } }, true, id => notified.push(id))
  assert.equal(saved.subject.x, source.subject.x)
  assert.ok(saved.pixelLayers?.subject)
  assert.equal(saved.textLayers[0].text, '79')
  assert.deepEqual(notified, [designId])
  const [candidate] = db.designs.listCandidates(designId)
  assert.deepEqual(candidate.layerIds, ['subject'])
  await desktopEdit(db.designs, editor, { artworkId: designId, revision: 3, operations: [textLayer('49')] })
  const choice = { designId, candidateId: candidate.candidateId }
  const preview = await call<{ applyBlocked?: string }>('preview_design_candidate', { ...choice, expectedRevision: 4 })
  assert.equal(preview.applyBlocked, undefined)
  const copy = await resolveCandidate(db.designs, tools, { ...choice, revision: 4, action: 'duplicate', name: 'Alternative' })
  assert.equal(editor.get(copy!.designId).subject.x, 83)
  assert.equal(editor.get(copy!.designId).textLayers[0].text, '49')
  assert.ok(editor.get(designId).pixelLayers?.subject)
  await assert.rejects(desktopEdit(db.designs, editor, { artworkId: designId, revision: 2, operations: [textLayer('89')] }))
})

test('a deleted text layer or a changed canvas cannot be silently restored by an AI candidate', async t => {
  const { call, editor, db, tools } = await setup(t)
  const { design: { designId } } = await call('create_design', create)
  await desktopEdit(db.designs, editor, { artworkId: designId, revision: 1, operations: [textLayer('79')] })
  await desktopEdit(db.designs, editor, { artworkId: designId, revision: 2, operations: [{ op: 'remove_text', layerId: 'price' }] })
  const receipt = await call('edit_design', { designId, requestId: 'stale-price', expectedRevision: 2, operations: [textLayer('49')] })
  assert.equal(receipt.applied, false)
  const choice = { designId, candidateId: receipt.candidate!.candidateId }
  assert.ok((await call<{ applyBlocked?: string }>('preview_design_candidate', { ...choice, expectedRevision: 3 })).applyBlocked)
  await assert.rejects(resolveCandidate(db.designs, tools, { ...choice, revision: 3, action: 'apply' }))
  const copy = await resolveCandidate(db.designs, tools, { ...choice, revision: 3, action: 'duplicate' })
  assert.equal(editor.get(copy!.designId).textLayers[0].text, '49')
  assert.deepEqual(editor.get(designId).textLayers, [])
  await desktopEdit(db.designs, editor, { artworkId: designId, revision: 3, operations: [{ op: 'set_size', width: 200, height: 300 }] })
  const afterSize = await call('edit_design', { designId, requestId: 'stale-subject', expectedRevision: 3,
    operations: [{ op: 'set_subject', subject: { y: 80 } }] })
  assert.equal(afterSize.applied, false)
  await assert.rejects(resolveCandidate(db.designs, tools, { designId, candidateId: afterSize.candidate!.candidateId, revision: 4, action: 'apply' }))
})

test('takeover while an AI layer loads retains one proposal even as the user continues drawing', async t => {
  const { editor, call, selection, changed, db } = await setup(t)
  const { design: { designId } } = await call('create_design', create)
  selection.editingDesignId = designId
  const prepare = editor.prepareEdit.bind(editor)
  let signalPaused!: () => void
  let resume!: () => void
  const paused = new Promise<void>(resolve => { signalPaused = resolve })
  const resumed = new Promise<void>(resolve => { resume = resolve })
  let prepares = 0
  t.mock.method(editor, 'prepareEdit', async (...args: Parameters<typeof prepare>) => {
    const edit = await prepare(...args)
    if (++prepares === 1) {
      selection.designBusy = true
      selection.manualTakeover = true
    } else if (prepares === 2) {
      signalPaused()
      await resumed
    }
    return edit
  })
  const input = { designId, expectedRevision: 1, requestId: 'background-import',
    operations: [{ op: 'add_image', layerId: 'brand', artworkId: 'logo' }] }
  const result = call('edit_design', input)
  await paused
  assert.deepEqual(changed, [])
  for (let i = 0; i < 4; i++) {
    await editor.paintLayerPixels({ artworkId: designId, layerId: 'subject', revision: i + 1,
      stroke: { type: 'eraser', opacity: 1, radius: 0.04, points: [{ x: 0.25, y: 0.2 + 0.1 * i }] } })
  }
  resume()
  const receipt = await result
  assert.equal(receipt.applied, false)
  assert.equal(receipt.design.revision, 5)
  assert.equal(receipt.candidate?.revision, 5)
  assert.equal(prepares, 2)
  assert.equal(editor.get(designId).imageLayers.length, 0)
  assert.deepEqual(editor.getEditorHistory(designId).entries.slice(1).map(entry => entry.actor), Array(4).fill('user'))
  assert.deepEqual(await call('edit_design', input), receipt)
  assert.equal(db.designs.listCandidates(designId).length, 1)
})

test('displaced AI text and stale image removal cannot resurrect a deleted layer or remove a new asset under the same ID', async t => {
  const { call, db, editor, tools } = await setup(t)
  const { design: { designId } } = await call('create_design', create)
  const write = (revision: number, ...operations: Args[]) =>
    desktopEdit(db.designs, editor, { artworkId: designId, revision, operations })
  const image = (artworkId: string) => ({ op: 'add_image', layerId: 'mark', artworkId })
  const remove = { op: 'remove_image', layerId: 'mark' }
  await write(1, textLayer('79'), image('logo'))
  await call('edit_design', { designId, expectedRevision: 2, requestId: 'ai-price', operations: [textLayer('69')] })
  await write(2, textLayer('49'))
  await write(4, { op: 'remove_text', layerId: 'price' }, remove, image('product'))
  const aiDelete = await call('edit_design', { designId, expectedRevision: 4, requestId: 'delete-logo', operations: [remove] })
  assert.equal(aiDelete.applied, false)
  const candidates = db.designs.listCandidates(designId)
  assert.equal(candidates.length, 2)
  for (const { candidateId } of candidates) {
    await assert.rejects(resolveCandidate(db.designs, tools, { designId, candidateId, revision: 5, action: 'apply' }), /另存/)
  }
  assert.equal(editor.get(designId).imageLayers[0].artworkId, 'product')
  assert.equal(editor.get(designId).textLayers.length, 0)
  assert.equal(editor.get(designId).revision, 5)
})
