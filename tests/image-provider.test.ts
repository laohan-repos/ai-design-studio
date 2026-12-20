import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import {
  createImageProvider, ProviderRejected, ProviderTerminalFailure, ProviderUnconfirmed,
  type ProviderCheckpoint, type ProviderControls
} from '../electron/image-provider'
import type { GeneratePayload } from '../src/types'

const key = 'test-private-token'
const root = 'https://service.example/v1'
const payload: GeneratePayload = {
  config: { id: 'model', name: 'Image', provider: 'compatible', taskType: 'text-to-image', apiKey: key, model: 'sample', baseUrl: root },
  count: 1, prompt: 'A postcard', quality: 'high', size: '1024x1024'
}
const png = createCanvas(24, 24).toBuffer('image/png')
const data = 'data:image/png;base64,' + png.toString('base64')
const image = () => Response.json({ data: [{ b64_json: png.toString('base64') }] })

function setup(mock: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const controller = new AbortController()
  const calls: { url: string; init: RequestInit }[] = []
  const saved: ProviderCheckpoint[] = []
  const events: string[] = []
  const controls: ProviderControls = {
    signal: controller.signal,
    beforeSubmit: async () => { events.push('persist') },
    checkpoint: async item => { saved.push(item); events.push(item.type) }
  }
  const provider = createImageProvider(async (_config, url, init) => {
    calls.push({ url, init })
    events.push(init.method!)
    return mock(url, init)
  }, 1)
  const request = (resume?: ProviderCheckpoint) => provider(payload, undefined, { ...controls, resume })
  return { provider, controls, controller, request, events, calls, saved }
}

test('generation persists its intent before a single POST and decodes the returned image', async () => {
  const job = setup(image)
  assert.equal(await job.request(), data)
  assert.deepEqual(job.events, ['persist', 'POST'])
  const [{ url, init }] = job.calls
  assert.equal(url, root + '/images/generations')
  assert.deepEqual(JSON.parse(String(init.body)), { model: 'sample', prompt: payload.prompt, size: payload.size, quality: 'high', n: 1 })
  assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + key)
  assert.equal(init.redirect, 'error')
  assert.equal(init.credentials, 'omit')
})

test('redraw sends a multipart reference and mask, while local errors and pre-submit cancellation send nothing', async () => {
  const job = setup(image)
  const redraw: GeneratePayload = { ...payload, config: { ...payload.config, taskType: 'image-to-image' }, image: data }
  assert.equal(await job.provider(redraw, png, job.controls), data)
  const [{ url, init }] = job.calls
  assert.equal(url, root + '/images/edits')
  const form = init.body as FormData
  assert.equal(form.get('n'), '1')
  assert.equal(form.get('model'), 'sample')
  for (const field of ['image[]', 'mask']) {
    const file = form.get(field) as Blob
    assert.equal(file.type, 'image/png')
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), png)
  }
  const local = setup(image)
  await assert.rejects(local.provider(payload, png, local.controls), ProviderRejected)
  assert.deepEqual(local.events, [])
  local.controls.beforeSubmit = async () => { throw new Error('storage unavailable') }
  await assert.rejects(local.request(), /storage unavailable/)
  local.controls.beforeSubmit = async () => local.controller.abort()
  await assert.rejects(local.request(), { name: 'AbortError' })
  assert.deepEqual(local.calls, [])
})

test('after a restart each persisted poll and download is GET-only, including progress and CDN credentials', async () => {
  const poll = root + '/jobs/7'
  const download = 'https://cdn.example/result.png?signature=temporary'
  const submit = setup(() => Response.json({ data: { task_id: '7', status_url: '/v1/jobs/7', progress: 4 } }, { status: 202 }))
  const store = submit.controls.checkpoint
  submit.controls.checkpoint = async item => { await store(item); submit.controller.abort() }
  await assert.rejects(submit.request(), { name: 'AbortError' })
  assert.deepEqual(submit.events, ['persist', 'POST', 'poll'])
  assert.deepEqual(submit.saved[0], { type: 'poll', taskId: '7', url: poll, progress: 4 })
  let polls = 0
  const worker = setup(url => {
    if (url === download) throw new Error('simulated disconnect')
    if (!polls++) return Response.json({ status: 'running', progress: '62%' })
    return Response.json({ status: 'succeeded', result: { images: [{ url: download }] } })
  })
  await assert.rejects(worker.request(submit.saved[0]), ProviderUnconfirmed)
  assert.deepEqual(worker.events, ['GET', 'poll', 'GET', 'download', 'GET'])
  assert.equal(worker.saved[0].progress, 62)
  assert.deepEqual(worker.saved[1], { type: 'download', taskId: '7', url: download, pollUrl: poll })
  for (const call of worker.calls.slice(0, 2)) {
    assert.equal(call.url, poll)
    assert.equal(new Headers(call.init.headers).get('Authorization'), 'Bearer ' + key)
    assert.equal(call.init.body, undefined)
  }
  const restored = setup(() => new Response(Uint8Array.from(png)))
  assert.equal(await restored.request(worker.saved[1]), data)
  assert.deepEqual(restored.events, ['GET'])
  for (const { url, init } of [worker.calls[2], restored.calls[0]]) {
    assert.equal(url, download)
    assert.equal(new Headers(init.headers).get('Authorization'), null)
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
  }
})

test('an expired download refreshes once via the trusted original poll without another POST', async () => {
  const pollUrl = root + '/jobs/2'
  const url = 'https://cdn.example/old'
  const fresh = 'https://cdn.example/fresh'
  const saved = { type: 'download' as const, url, pollUrl, taskId: '2' }
  const denied = () => new Response(null, { status: 403 })
  const job = setup(target => target === url ? denied() : target === pollUrl ?
    Response.json({ data: [{ url: fresh }] }) : new Response(Uint8Array.from(png)))
  assert.equal(await job.request(saved), data)
  assert.deepEqual(job.events, ['GET', 'poll', 'GET', 'download', 'GET'])
  assert.deepEqual(job.calls.map(call => call.url), [url, pollUrl, fresh])
  const expired = setup(target => target === pollUrl ? Response.json({ data: [{ url }] }) : denied())
  await assert.rejects(expired.request(saved), ProviderUnconfirmed)
  assert.equal(expired.calls.length, 3)
  const untrusted = setup(denied)
  await assert.rejects(untrusted.request({ ...saved, pollUrl: 'https://other.example/jobs' }), ProviderUnconfirmed)
  assert.equal(untrusted.calls.length, 1)
})

test('HTTP 202 Location allows safe polling and an explicit terminal failure is not an ambiguous POST', async () => {
  const job = setup((_url, init) => init.method === 'POST'
    ? new Response(null, { status: 202, headers: { Location: '/v1/result/99' } })
    : Response.json({ status: 'failed', task_id: 99, message: key }))
  await assert.rejects(job.request(), error => error instanceof ProviderTerminalFailure && error.taskId === '99' && !error.message.includes(key))
  assert.deepEqual(job.events, ['persist', 'POST', 'poll', 'GET'])
  assert.equal(job.calls[1].url, root + '/result/99')
  const noLink = setup(() => Response.json({ id: 'only-id', status: 'queued' }, { status: 202 }))
  await assert.rejects(noLink.request(), error => error instanceof ProviderUnconfirmed && error.taskId === 'only-id')
  assert.deepEqual(noLink.events, ['persist', 'POST'])
})

test('server errors, timeouts and malformed images are never retried or displayed as definite rejections', async () => {
  for (const status of [400, 401, 429, 408, 409, 500, 503]) {
    const job = setup(() => new Response(key, { status }))
    const Expected = [400, 401, 429].includes(status) ? ProviderRejected : ProviderUnconfirmed
    await assert.rejects(job.request(), error => error instanceof Expected && !error.message.includes(key))
    assert.deepEqual(job.events, ['persist', 'POST'])
  }
  for (const failure of [
    () => { throw new Error(key) },
    () => new Response('<html>' + key),
    () => Response.json({ images: [{ base64: 'aW52YWxpZA==' }] })
  ]) {
    const job = setup(failure)
    await assert.rejects(job.request(), error => error instanceof ProviderUnconfirmed && !error.message.includes(key))
    assert.deepEqual(job.events, ['persist', 'POST'])
  }
  const expiredLink = setup(() => new Response(key, { status: 403 }))
  await assert.rejects(expiredLink.request({ type: 'download', url: 'https://cdn.example/image' }), ProviderUnconfirmed)
  assert.deepEqual(expiredLink.events, ['GET'])
})

test('poll authentication cannot follow an external link or persist a URL containing the API key', async () => {
  for (const url of ['https://attacker.example/status', 'https://user:pass@service.example/jobs',
    'file:///tmp/result', 'https://service.example/tasks?key=' + key]) {
    const job = setup(() => Response.json({ status_url: url }))
    await assert.rejects(job.request(), ProviderUnconfirmed)
    await assert.rejects(job.request({ type: 'poll', url }), ProviderUnconfirmed)
    assert.deepEqual(job.events, ['persist', 'POST'])
  }
  const job = setup(() => Response.json({ data: [{ url: 'http://other.example/result.png' }] }))
  await assert.rejects(job.request(), ProviderUnconfirmed)
  assert.deepEqual(job.events, ['persist', 'POST'])
})

test('cancellation aborts a pending download and ignores even a late success', async () => {
  const job = setup((_url, init) => {
    if (init.method === 'POST') return Response.json({ data: [{ url: '/v1/result.png' }] })
    job.controller.abort()
    return new Response(Uint8Array.from(png))
  })
  await assert.rejects(job.request(), { name: 'AbortError' })
  assert.equal(job.calls[1].init.signal?.aborted, true)
  assert.deepEqual(job.events, ['persist', 'POST', 'download', 'GET'])
})
