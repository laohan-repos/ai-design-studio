import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describeEditorContext } from '../electron/editor-context'
import { createImageProvider } from '../electron/image-provider'
import { ImageJobs } from '../electron/image-jobs'
import { createStudioMcpTools } from '../electron/mcp-tools'
import type { PhotoEdits } from '../electron/photo-edits'
import { PosterService } from '../electron/poster-service'
import type { DesignSummary } from '../src/lib/design'
import type { EditorHistory } from '../src/lib/editor-history'
import type { ImageJob } from '../src/lib/image-jobs'
import type { EditorSelection } from '../src/lib/photo-edits'
import type { PosterDocument } from '../src/lib/poster'
import type { McpWorkspaceChange } from '../src/types'
import { testDatabase } from './test-database'

const canvasId = 'default-canvas'
const artworkId = 'product'
const selection = { include: [{ type: 'rectangle' as const, box: { x: .25, y: .25, width: .5, height: .5 } }], exclude: [], feather: 0 }
const redraw = { layerId: 'subject', prompt: 'Blue square', modelId: 'editor', selection }
type Args = Record<string, unknown>
type History = { history: EditorHistory }
type ImageResult = { mimeType: string; type: string; data: string }

function image(color: string) {
  const canvas = createCanvas(80, 80)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 80, 80)
  return canvas
}

async function connect(t: TestContext, factory: ReturnType<typeof createStudioMcpTools>) {
  const server = factory()
  const agent = new Client({ name: 'image-job-test', version: '1' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  t.after(async () => { await agent.close(); await server.close() })
  await server.connect(serverSide)
  await agent.connect(clientSide)
  async function raw(name: string, args: Args, fail = false) {
    const response = await agent.callTool({ name, arguments: args })
    assert.equal(!!response.isError, fail, name + ' ' + JSON.stringify(response.content).slice(0, 300))
    assert.doesNotMatch(JSON.stringify(response), /private-test-key|signed-ticket/)
    return response
  }
  async function call<T = ImageJob>(name: string, args: Args = {}) {
    return (await raw(name, args)).structuredContent as T
  }
  async function phase(jobId: string, expected: 'polling' | 'completed') {
    const deadline = Date.now() + 5000
    for (;;) {
      const job = await call('get_image_job', { jobId })
      if (job.phase === expected) return job
      assert.ok(job.canCancel && Date.now() < deadline, JSON.stringify(job))
      await wait(5)
    }
  }
  async function preview(jobId: string, name = 'preview_image_job') {
    const response = await raw(name, { jobId })
    const meta = response.structuredContent as ImageJob & { draftId?: string }
    const [result] = response.content as ImageResult[]
    assert.equal(meta.jobId, jobId)
    assert.equal(result.type, 'image')
    assert.equal(result.mimeType, 'image/png')
    const image = await loadImage(Buffer.from(result.data, 'base64'))
    const ctx = createCanvas(image.width, image.height).getContext('2d')
    ctx.drawImage(image, 0, 0)
    assert.deepEqual([...ctx.getImageData(40, 40, 1, 1).data], [0, 0, 255, 255])
    if (meta.kind === 'redraw') assert.deepEqual([...ctx.getImageData(2, 2, 1, 1).data], [255, 0, 0, 255])
    return meta
  }
  return { agent, call, phase, preview, fails: (name: string, args: Args) => raw(name, args, true) }
}

async function setup(t: TestContext) {
  const { root, open } = await testDatabase(t)
  const db = await open()
  const config = { provider: 'compatible' as const, baseUrl: 'https://provider.invalid/v1', apiKey: 'private-test-key', model: 'example' }
  await db.saveModels([
    { ...config, id: 'generator', name: 'T2I', taskType: 'text-to-image' },
    { ...config, id: 'editor', name: 'I2I', taskType: 'image-to-image' }
  ])
  await db.saveArtworks([{ canvasId, id: artworkId, src: image('red').toDataURL('image/png'), prompt: 'Red',
    x: 0, y: 0, width: 320, createdAt: 1 }])

  // Hold the simulated service in mid-flight until the desktop edits and
  // progress checks have run. Nothing in this test contacts a real provider.
  const posts: RequestInit[] = []
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  const provider = createImageProvider(async (_config, _url, init) => {
    if (init.method === 'POST') {
      posts.push(init)
      return Response.json({ task_id: 'fake-' + posts.length, status_url: '/poll?token=signed-ticket',
        status: 'running', progress: '37%' }, { status: 202 })
    }
    await ready
    return Response.json({ data: [{ b64_json: image('blue').toBuffer('image/png').toString('base64') }] })
  }, 1)
  const view: EditorSelection = { canvasId, selectedArtworkIds: [artworkId] }
  const events: McpWorkspaceChange[] = []
  const publish = (change: McpWorkspaceChange) => { events.push(change) }
  const posters = new PosterService(db, root, () => {}, publish)
  const editor = new PosterService(db.designs, root, () => {}, publish)
  const designs = { editor, created() {}, isBusy: () => !!view.designBusy,
    selection: (id: string) => view.editingDesignId === id ? view : undefined }
  const jobs = new ImageJobs(db, { provider, posters, designs, publish, changed() {} })
  t.after(() => { jobs.close(); release() })
  await jobs.start()
  const unused = (): never => assert.fail('Unexpected call outside image jobs')
  const factory = createStudioMcpTools(db, () => jobs, publish, posters, { retouch: unused, applyVersion: unused },
    { photoEdits: {} as PhotoEdits, editorContext: () => describeEditorContext(db, view) },
    input => db.changeArtworkGroups(input), designs)
  const a = await connect(t, factory)
  const b = await connect(t, factory)
  return { db, a, b, view, editor, posts, events, release }
}

test('MCP image jobs share one submission across clients, expose progress and preview, and keep generated versions separate', async t => {
  const { db, a, b, posts, events, release } = await setup(t)
  const names = (await a.agent.listTools()).tools.map(tool => tool.name)
  for (const command of ['generate_image', 'generate_image_version', 'redraw_design_region', 'get_image_job', 'list_image_jobs',
    'set_image_queue_paused', 'cancel_image_job', 'retry_image_job', 'preview_image_job', 'apply_image_job', 'preview_poster_layer_region',
    'get_poster_region_job', 'save_poster_layer_region']) assert.ok(names.includes(command), command)

  const request = { canvasId, prompt: 'Landscape', requestId: 'art-1' }
  await a.call('set_image_queue_paused', { paused: true })
  assert.equal((await b.call<{ paused: boolean }>('list_image_jobs')).paused, true)
  const [{ jobId }, other] = await Promise.all([a.call('generate_image', request), b.call('generate_image', request)])
  assert.equal(other.jobId, jobId)
  assert.equal(other.status, 'queued')
  assert.equal(posts.length, 0)
  await b.call('set_image_queue_paused', { paused: false })
  const running = await b.phase(jobId, 'polling')
  assert.equal(running.providerTaskId, 'fake-1')
  assert.equal(running.progress, 37)
  assert.equal(running.actor, 'ai')
  assert.equal((await a.call('preview_image_job', { jobId })).status, 'running')
  const list = await b.call<{ jobs: ImageJob[]; total: number }>('list_image_jobs', { canvasId, status: 'running' })
  assert.equal(list.total, 1)
  assert.deepEqual(list.jobs, [running])
  await b.fails('generate_image', { ...request, prompt: 'Another prompt' })
  assert.equal(db.getCanvasArtworkCount(canvasId), 1)
  assert.equal(posts.length, 1)
  release()
  const complete = await a.phase(jobId, 'completed')
  assert.equal(complete.progress, 100)
  assert.equal((await b.call('generate_image', request)).jobId, jobId)
  assert.equal((await b.preview(jobId)).artworkId, complete.artworkId)
  await b.fails('get_poster_region_job', { jobId })
  assert.equal(events.filter(event => event.type === 'artwork_created').length, 1)
  assert.equal(db.getCanvasArtworkCount(canvasId), 2)

  const source = db.getArtworkReference(artworkId)!.currentVersionId
  const version = await b.call('generate_image_version', { artworkId, versionId: source, prompt: 'Blue', requestId: 'version' })
  const result = await a.phase(version.jobId, 'completed')
  assert.notEqual(result.versionId, source)
  assert.equal((await a.preview(version.jobId)).versionId, result.versionId)
  assert.equal(db.getArtworkReference(artworkId)!.currentVersionId, source)
  assert.equal(db.listArtworkVersionMetadata(artworkId).length, 2)
  assert.equal(posts.length, 2)
  assert.ok(posts[1].body instanceof FormData && !posts[1].body.has('mask'))
})

test('MCP clients cancel and resume the same provider task without submitting a second generation', async t => {
  const { db, a, b, posts, release } = await setup(t)
  const { jobId } = await a.call('generate_image', { canvasId, prompt: 'Mountains', requestId: 'poster' })
  const running = await b.phase(jobId, 'polling')
  const target = { jobId, attempt: running.attempt }
  const stopped = await b.call('cancel_image_job', target)
  assert.equal(stopped.status, 'cancelled')
  assert.equal(stopped.canRetry, true)
  assert.equal(stopped.requiresConfirmation, false)
  assert.equal(db.getCanvasArtworkCount(canvasId), 1)
  const retries = await Promise.all([a.call('retry_image_job', target), b.call('retry_image_job', target)])
  assert.deepEqual(retries.map(job => job.attempt), [2, 2])
  await b.fails('cancel_image_job', target)
  release()
  const completed = await a.phase(jobId, 'completed')
  assert.equal(completed.attempt, 2)
  assert.equal(completed.providerTaskId, running.providerTaskId)
  assert.equal(db.getCanvasArtworkCount(canvasId), 2)
  assert.equal(posts.length, 1)
})

test('MCP design redraw uses the live selection and applies once after unrelated desktop edits', async t => {
  const { a, b, view, editor, posts, release } = await setup(t)
  const { design: { designId } } = await a.call<{ design: DesignSummary }>('create_design',
    { canvasId, artworkId, requestId: 'design', name: 'B' })
  Object.assign(view, { editingDesignId: designId, activeLayerId: 'subject', selection, editorRevision: 1 })
  const { designTarget } = await a.call<ReturnType<typeof describeEditorContext>>('get_editor_context')
  const selected = designTarget!.selection!
  const request = { ...redraw, designId, expectedRevision: 1, requestId: 'redraw-1',
    selection: selected.mask, expectedSelectionId: selected.selectionId }
  await a.fails('redraw_design_region', { ...request, expectedSelectionId: 'old' })
  const { jobId } = await a.call('redraw_design_region', request)
  assert.equal((await b.phase(jobId, 'polling')).designId, designId)
  assert.equal(posts.length, 1)
  assert.ok(posts[0].body instanceof FormData && posts[0].body.has('mask'))
  await editor.edit({ artworkId: designId, revision: 1, operations: [{ op: 'set_shadow', shadow: { visible: true } }] })
  release()
  await b.phase(jobId, 'completed')
  assert.equal((await a.preview(jobId)).applied, false)
  assert.equal(editor.get(designId).revision, 2)
  await a.fails('apply_image_job', { jobId })
  await a.fails('save_poster_layer_region', { draftId: jobId })
  const apply = { jobId, confirm: true }
  view.pendingLayerId = 'subject'
  await a.fails('apply_image_job', apply)
  view.pendingLayerId = undefined
  const applied = await Promise.all([a.call('apply_image_job', apply), b.call('apply_image_job', apply)])
  assert.ok(applied.every(result => result.applied))
  assert.ok((await b.call('apply_image_job', apply)).applied)
  const saved = editor.get(designId)
  assert.ok(saved.pixelLayers?.subject)
  assert.equal(saved.shadow.visible, true)
  assert.equal(saved.revision, 3)
  const { history } = await b.call<History>('get_design_history', { designId })
  assert.deepEqual(history.entries.map(entry => entry.actor), ['ai', 'user', 'ai'])
  assert.equal(posts.length, 1)
})

test('a late design redraw remains previewable after a same-layer change without overwriting the user', async t => {
  const { a, b, editor, posts, release } = await setup(t)
  const { design: { designId } } = await a.call<{ design: DesignSummary }>('create_design',
    { canvasId, artworkId, requestId: 'design', name: 'B' })
  const { jobId } = await a.call('redraw_design_region', { ...redraw, designId, expectedRevision: 1, requestId: 'redraw' })
  await a.phase(jobId, 'polling')
  await editor.edit({ artworkId: designId, revision: 1, operations: [{ op: 'set_subject', subject: { x: 72 } }] })
  release()
  await b.phase(jobId, 'completed')
  await b.fails('apply_image_job', { jobId, confirm: true })
  assert.equal((await a.preview(jobId)).applied, false)
  const saved = editor.get(designId)
  assert.equal(saved.subject.x, 72)
  assert.equal(saved.pixelLayers?.subject, undefined)
  assert.equal(saved.revision, 2)
  assert.equal(posts.length, 1)
})

test('redraws keep a preview but drop the pending patch when the target is deleted before or after delivery', async t => {
  const { db, a, b, release } = await setup(t)
  const { design: { designId } } = await a.call<{ design: DesignSummary }>('create_design',
    { canvasId, artworkId, requestId: 'design', name: 'B' })
  const { jobId } = await a.call('redraw_design_region', { ...redraw, designId, expectedRevision: 1, requestId: 'redraw' })
  const { poster } = await a.call<{ poster: PosterDocument }>('open_poster', { artworkId })
  const legacy = await a.call('preview_poster_layer_region', { ...redraw, artworkId, revision: poster.revision, mode: 'redraw' })
  await a.phase(jobId, 'polling')
  await b.phase(legacy.jobId, 'polling')
  await db.designs.delete(designId, 1)
  release()
  assert.equal((await a.phase(jobId, 'completed')).detached, true)
  assert.equal((await b.phase(legacy.jobId, 'completed')).detached, undefined)
  await db.deleteArtwork(artworkId)
  for (const id of [jobId, legacy.jobId]) {
    const preview = await a.preview(id)
    assert.equal(preview.detached, true)
    assert.equal(preview.draftId, undefined)
    await a.fails('apply_image_job', { jobId: id, confirm: true })
  }
})

test('legacy poster redraw works through the shared MCP queue, including retries without requestId', async t => {
  const { a, b, posts, release } = await setup(t)
  const { poster } = await a.call<{ poster: PosterDocument }>('open_poster', { artworkId })
  const input = { ...redraw, artworkId, revision: poster.revision, mode: 'redraw' }
  const { jobId } = await a.call('preview_poster_layer_region', input)
  await b.phase(jobId, 'polling')
  assert.equal((await b.call('get_poster_region_job', { jobId })).progress, 37)
  assert.equal((await b.call('preview_poster_layer_region', input)).jobId, jobId)
  release()
  await a.phase(jobId, 'completed')
  const { draftId } = await b.preview(jobId, 'get_poster_region_job')
  assert.equal(draftId, jobId)
  const saved = await a.call<{ poster: PosterDocument }>('save_poster_layer_region', { draftId })
  const repeated = await b.call<{ poster: PosterDocument }>('save_poster_layer_region', { draftId })
  assert.deepEqual(repeated, saved)
  assert.ok(saved.poster.pixelLayers?.subject)
  assert.equal(saved.poster.revision, poster.revision + 1)
  assert.equal((await a.call('get_image_job', { jobId })).applied, true)
  const { history } = await b.call<History>('get_editor_history', { artworkId })
  assert.equal(history.entries.at(-1)?.actor, 'ai')
  assert.equal(posts.length, 1)
})
