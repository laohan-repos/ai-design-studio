import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createCanvas } from '@napi-rs/canvas'
import { ImageJobs } from '../electron/image-jobs'
import { createImageProvider, ProviderRejected, ProviderUnconfirmed } from '../electron/image-provider'
import { PosterService } from '../electron/poster-service'
import { Database } from '../electron/sqlite'
import type { StudioDatabase } from '../electron/database'
import type { ImageJob } from '../src/lib/image-jobs'
import type { ModelConfig } from '../src/types'
import { testDatabase } from './test-database'

const canvasId = 'default-canvas'
const model: ModelConfig = { id: 'a', name: 'Studio', taskType: 'text-to-image', provider: 'compatible',
  baseUrl: 'https://local.example/v1', apiKey: 'test-secret-key', model: 'image' }
const generate = { kind: 'generate', canvasId, prompt: 'mountain', requestId: 'a' }
const png = createCanvas(64, 64).toDataURL('image/png')
type Provider = ReturnType<typeof createImageProvider>

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function setup(t: TestContext) {
  const { open, root } = await testDatabase(t)
  const db = await open()
  await db.saveModels([model])
  function service(db: StudioDatabase, provider: Provider, changed: () => void = () => {}) {
    const editor = new PosterService(db.designs, root, () => {})
    const queue = new ImageJobs(db, { provider, posters: new PosterService(db, root, () => {}),
      designs: { editor, isBusy: () => false, created() {} }, changed, publish() {} })
    t.after(() => queue.close())
    return queue
  }
  async function restart(queue: ImageJobs, source: StudioDatabase) {
    queue.close()
    await source.flush()
    source.close()
    return open()
  }
  return { db, service, root, restart }
}

async function until(queue: ImageJobs, jobId: string, status: ImageJob['status']) {
  for (let i = 0; i < 500; i++) {
    const item = queue.get(jobId)
    if (item.status === status) return item
    await wait(4)
  }
  assert.fail('expected ' + status + ', received ' + JSON.stringify(queue.get(jobId)))
}

test('pausing during preparation blocks submission across restarts until the queue is resumed', async t => {
  const { db, restart, service } = await setup(t)
  const preparing = gate(), ready = gate()
  let posts = 0
  const provider: Provider = async (_, _mask, work) => {
    preparing.release()
    await ready.wait
    await work.beforeSubmit()
    posts++
    return png
  }
  const first = service(db, provider)
  await first.start()
  const job = await first.submit(generate, 'user')
  await preparing.wait
  await first.setPaused(true)
  ready.release()
  await until(first, job.jobId, 'queued')
  const next = await restart(first, db)
  const second = service(next, provider)
  await second.start()
  assert.equal(second.paused, true)
  assert.equal(second.get(job.jobId).submitted, false)
  assert.equal(posts, 0)
  await second.setPaused(false)
  await until(second, job.jobId, 'completed')
  assert.equal(posts, 1)
})

test('only unsent work and previously received output resume locally after a restart', async t => {
  const { db, restart, service } = await setup(t)
  let posts = 0
  const provider: Provider = async (_, _mask, work) => {
    await work.beforeSubmit()
    posts++
    return png
  }
  const first = service(db, provider)
  const queued = await first.submit(generate, 'ai')
  assert.equal(queued.status, 'queued')
  const next = await restart(first, db)
  const received = gate()
  const second = service(next, provider, () => {
    if (second.get(queued.jobId).phase === 'saving') {
      second.close()
      received.release()
    }
  })
  await second.start()
  await received.wait
  assert.equal(next.getCanvasArtworkCount(canvasId), 0)
  const last = await restart(second, next)
  const third = service(last, provider)
  await third.start()
  const result = await until(third, queued.jobId, 'completed')
  assert.equal(last.getCanvasArtworkCount(canvasId), 1)
  assert.equal((await third.preview(result.jobId)).src, png)
  assert.deepEqual(await third.submit(generate, 'user'), result)
  await assert.rejects(third.submit({ ...generate, prompt: 'other' }, 'ai'), /requestId/)
  assert.equal(posts, 1)
})

test('ambiguous POST is held across restarts until confirmation, and double retry dispatches only once', async t => {
  const { db, restart, service } = await setup(t)
  let posts = 0
  const sent = gate()
  const response = gate()
  const provider: Provider = async (_, _mask, work) => {
    await work.beforeSubmit()
    if (++posts === 1) { sent.release(); await response.wait }
    return png
  }
  const first = service(db, provider)
  await first.start()
  const { jobId } = await first.submit(generate, 'ai')
  await sent.wait
  const next = await restart(first, db)
  const second = service(next, provider)
  await second.start()
  response.release()
  const ambiguous = await second.submit(generate, 'ai')
  assert.equal(ambiguous.status, 'uncertain')
  assert.equal(ambiguous.requiresConfirmation, true)
  await assert.rejects(second.retry(jobId, 1), /扣费/)
  assert.equal(posts, 1)
  await Promise.all([second.retry(jobId, 1, true), second.retry(jobId, 1, true)])
  const finished = await until(second, jobId, 'completed')
  assert.equal(finished.attempt, 2)
  assert.equal(posts, 2)
  assert.equal(next.getCanvasArtworkCount(canvasId), 1)
  await assert.rejects(second.retry(jobId, 2, true))
  assert.equal((await second.retry(jobId, 1, true)).attempt, 2)
})

test('restored provider checkpoints only perform GET and do not disclose download credentials', async t => {
  const { db, service, restart } = await setup(t)
  const methods: string[] = []
  const poll = gate(), download = gate()
  const provider = createImageProvider(async (_config, url, init) => {
    methods.push(init.method!)
    if (init.method === 'POST') return Response.json({ task_id: 'ref1', status_url: '/task', progress: 37 })
    if (url.endsWith('/task')) return Response.json({ data: [{ url: 'https://cdn.example/img?token=signed' }] })
    return new Response(Buffer.from(png.split(',')[1], 'base64'))
  }, 1)
  const first = service(db, provider, () => {
    if (first.list()[0]?.phase === 'polling') { first.close(); poll.release() }
  })
  await first.start()
  const { jobId } = await first.submit(generate, 'ai')
  await poll.wait
  assert.equal(first.get(jobId).progress, 37)
  await first.setPaused(true)
  const next = await restart(first, db)
  const second = service(next, provider, () => {
    if (second.get(jobId).phase === 'downloading') { second.close(); download.release() }
  })
  await second.start()
  assert.equal(second.paused, true)
  await download.wait
  assert.doesNotMatch(JSON.stringify(second.list()), /signed|test-secret/)
  const last = await restart(second, next)
  const third = service(last, provider)
  await third.start()
  await until(third, jobId, 'completed')
  assert.deepEqual(methods, ['POST', 'GET', 'GET'])
  assert.equal(last.getCanvasArtworkCount(canvasId), 1)
})

test('cancellation fences off a late result, including an immediate retry on the same job', async t => {
  const { db, service } = await setup(t)
  const delayed = gate()
  let posts = 0
  const queue = service(db, async (_, _mask, work) => {
    await work.beforeSubmit()
    if (++posts === 1) await delayed.wait
    return png
  })
  await queue.start()
  const { jobId } = await queue.submit(generate, 'user')
  while (!posts) await wait(2)
  assert.equal((await queue.cancel(jobId, 1)).requiresConfirmation, true)
  await queue.retry(jobId, 1, true)
  await assert.rejects(queue.cancel(jobId, 1), /重试/)
  delayed.release()
  assert.equal((await until(queue, jobId, 'completed')).attempt, 2)
  assert.equal(posts, 2)
  assert.equal(db.getCanvasArtworkCount(canvasId), 1)
})

test('insertion and job completion roll back together, and retry saves the original output without a POST', async t => {
  const { db, root, restart, service } = await setup(t)
  const sql = new Database(join(root, 'studio.db'))
  sql.exec("CREATE TRIGGER prevent_job_save BEFORE UPDATE ON image_jobs WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT, 'disk full'); END")
  let posts = 0
  const provider: Provider = async (_, _mask, work) => { await work.beforeSubmit(); posts++; return png }
  const first = service(db, provider)
  await first.start()
  const { jobId } = await first.submit(generate, 'ai')
  const failed = await until(first, jobId, 'failed')
  assert.equal(failed.requiresConfirmation, false)
  assert.equal(db.getCanvasArtworkCount(canvasId), 0)
  sql.exec('DROP TRIGGER prevent_job_save')
  sql.close()
  const next = await restart(first, db)
  const second = service(next, provider)
  await second.start()
  await second.retry(jobId, 1)
  await until(second, jobId, 'completed')
  assert.equal(posts, 1)
  assert.equal(next.getCanvasArtworkCount(canvasId), 1)
})

test('definitive rejection is retryable, unknown outcomes need confirmation and identical legacy requests share a receipt', async t => {
  const { db, service } = await setup(t)
  let calls = 0
  const queue = service(db, async (_, _mask, controls) => {
    await controls.beforeSubmit()
    if (++calls === 1) throw new ProviderRejected('HTTP 429')
    throw new ProviderUnconfirmed('无法确认', 'order-id')
  })
  await queue.start()
  const legacy = { kind: 'generate', canvasId, prompt: 'canyon' }
  const { jobId } = await queue.submit(legacy, 'ai')
  assert.equal((await until(queue, jobId, 'failed')).requiresConfirmation, false)
  await queue.retry(jobId, 1)
  const job = await until(queue, jobId, 'uncertain')
  assert.equal(job.providerTaskId, 'order-id')
  assert.equal(job.requiresConfirmation, true)
  await assert.rejects(queue.retry(jobId, 2), /扣费/)
  assert.deepEqual(await queue.submit(legacy, 'ai'), job)
  assert.equal(calls, 2)
})

test('queued cancellation, endpoint changes and missing destinations cannot silently send a new request', async t => {
  const { db, service } = await setup(t)
  let calls = 0
  const queue = service(db, async (_, _mask, controls) => { await controls.beforeSubmit(); calls++; return png })
  const a = await queue.submit(generate, 'ai')
  const b = await queue.submit({ ...generate, requestId: 'b' }, 'user')
  assert.equal((await queue.cancel(a.jobId, 1)).submitted, false)
  await db.saveModels([{ ...model, baseUrl: 'https://other.example/v1' }])
  await queue.start()
  await until(queue, b.jobId, 'failed')
  assert.equal(queue.get(a.jobId).status, 'cancelled')
  assert.equal(calls, 0)
  await db.saveModels([model])
  await queue.retry(a.jobId, 1)
  await until(queue, a.jobId, 'completed')
  await assert.rejects(queue.submit({ ...generate, requestId: 'deleted', canvasId: 'missing' }, 'user'))
  assert.equal(calls, 1)
})

test('M3 migration backs up the old schema once before creating the durable queue', async t => {
  const { root, db, restart, service } = await setup(t)
  const queue = service(db, async () => png)
  const old = new Database(join(root, 'studio.db'))
  old.exec('DROP TABLE image_jobs; PRAGMA user_version = 3')
  old.close()
  const next = await restart(queue, db)
  assert.deepEqual(next.imageJobs.list(), [])
  const again = await restart(service(next, async () => png), next)
  assert.deepEqual(again.imageJobs.list(), [])
  const backups = (await readdir(root)).filter(name => name.includes('.before-image-jobs-'))
  assert.equal(backups.length, 1)
  const original = new Database(join(root, backups[0], 'original.db'), { readOnly: true })
  try {
    assert.equal(original.rows('PRAGMA user_version')[0][0], 3)
    assert.equal(original.get("SELECT 1 FROM sqlite_master WHERE name='image_jobs'"), undefined)
  } finally { original.close() }
})
