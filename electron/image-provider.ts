import { loadImage } from '@napi-rs/canvas'
import { setTimeout as wait } from 'node:timers/promises'
import { imageEndpoint, normalizeModelConfig, proxyRules } from '../src/lib/models'
import type { GeneratePayload, ModelConfig } from '../src/types'
import { imageMime } from './local-image'

// A checkpoint can include a signed CDN link. Keep it private to the job store.
export type ProviderCheckpoint = { type: 'poll' | 'download'; url: string; taskId?: string; progress?: number; pollUrl?: string }
export type ProviderControls = {
  signal: AbortSignal
  resume?: ProviderCheckpoint
  beforeSubmit(): Promise<void>
  checkpoint(value: ProviderCheckpoint): Promise<void>
}
type FetchModel = (config: ModelConfig, url: string, init: RequestInit) => Promise<Response>

export class ProviderRejected extends Error {}
export class ProviderTerminalFailure extends Error {
  constructor(message: string, readonly taskId?: string) { super(message) }
}
export class ProviderUnconfirmed extends Error {
  constructor(message: string, readonly taskId?: string) { super(message) }
}

function submitBody(payload: GeneratePayload, mask: Buffer | undefined) {
  const { config, prompt, size, quality, image } = payload
  if (payload.count !== 1 || !prompt.trim()) throw new ProviderRejected('每个任务生成一张图片，请填写提示词')
  const fields = { model: config.model, prompt, size, quality, n: 1 }
  if (!image) {
    if (mask || config.taskType === 'image-to-image') throw new ProviderRejected('图生图或局部重绘缺少原图')
    return JSON.stringify(fields)
  }
  const match = image.match(/^data:(image\/[\w.+-]+);base64,(.+)$/)
  if (!match) throw new ProviderRejected('参考图片格式无效，请重新上传图片')
  const [, mime, content] = match
  const extensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
  if (config.provider === 'openai' && !extensions[mime]) throw new ProviderRejected('OpenAI 图片编辑支持 PNG、JPEG 和 WebP 参考图片')
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, String(value))
  form.append('image[]', new Blob([Buffer.from(content, 'base64')], { type: mime }), 'reference.' + (extensions[mime] || 'png'))
  if (mask) form.append('mask', new Blob([Uint8Array.from(mask)], { type: 'image/png' }), 'selection.png')
  return form
}

function httpUrl(raw: string, base?: URL) {
  const url = raw.trim() && URL.canParse(raw, base) ? new URL(raw, base) : undefined
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
  url.hash = ''
  return url
}

function checkedLink(link: ProviderCheckpoint, base: URL, endpoint: URL, key: string) {
  const url = httpUrl(link.url, base)
  // Only the configured service can issue authenticated polls. Anonymous
  // downloads may point at a different HTTPS host (e.g. a signed CDN).
  if (!url || (url.origin !== endpoint.origin && (link.type !== 'download' || url.protocol !== 'https:')) ||
    [...url.searchParams.values()].includes(key) || (key.length >= 8 && url.href.includes(encodeURIComponent(key)))) {
    throw new ProviderUnconfirmed('服务返回的任务或图片地址不可用', link.taskId)
  }
  return { ...link, url: url.href }
}

async function imageResult(bytes: Buffer, signal: AbortSignal, taskId?: string) {
  const mime = imageMime(bytes)
  const image = mime && await loadImage(bytes).catch(() => undefined)
  signal.throwIfAborted()
  if (!image || !image.width || !image.height) throw new ProviderUnconfirmed('服务返回的图片无法解码', taskId)
  return 'data:' + mime + ';base64,' + bytes.toString('base64')
}

const object = (x: unknown) => x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {}
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined

function readResult(value: unknown, key: string) {
  const root = object(value)
  const meta = { ...root, ...object(root.data) }
  const result = object(meta.result ?? meta.output)
  const images = [meta.data, meta.images, result.data, result.images, meta.result, meta.output].find(Array.isArray)
  const first = object(images?.[0] ?? result)
  const id = meta.task_id ?? meta.taskId ?? meta.job_id ?? meta.id
  const candidate = typeof id === 'string' || typeof id === 'number' ? String(id) : ''
  const taskId = /^[\w.:-]{1,160}$/.test(candidate) && candidate !== key && !(key.length >= 8 && candidate.includes(key))
    ? candidate : undefined
  const raw = meta.progress
  const percent = typeof raw === 'number' ? raw : Number(text(raw)?.replace(/%$/, ''))
  return {
    taskId, status: text(meta.status ?? meta.state)?.toLowerCase(),
    progress: percent >= 0 && percent <= 100 ? Math.floor(percent) : undefined,
    poll: text(meta.status_url ?? meta.statusUrl ?? meta.poll_url ?? meta.pollUrl ?? object(meta.links).status),
    b64: text(first.b64_json ?? first.base64 ?? meta.b64_json ?? meta.base64),
    url: text(first.url ?? meta.image_url)
  }
}

// Each invocation has exactly one possible path to a POST, and that path is
// unreachable when restoring a poll or download after a restart.
export function createImageProvider(fetchModel: FetchModel, pollIntervalMs = 2000) {
  return async (payload: GeneratePayload, mask: Buffer | undefined, controls: ProviderControls): Promise<string> => {
    const config = normalizeModelConfig(payload.config)
    if (!config.apiKey || !config.model) throw new ProviderRejected('请先在模型配置中填写 API Key 和模型 ID')
    if (config.provider === 'openai' && config.proxyEnabled) proxyRules(config.proxyUrl ?? '')
    const endpoint = httpUrl(imageEndpoint(config.baseUrl, payload.image ? 'image-to-image' : config.taskType))
    if (!endpoint) throw new ProviderRejected('请检查模型服务地址')
    const signal = AbortSignal.any([controls.signal, AbortSignal.timeout(600_000)])
    let checkpoint = controls.resume && checkedLink(controls.resume, endpoint, endpoint, config.apiKey)
    let taskId = checkpoint?.taskId
    let refreshed = false
    let body: BodyInit | undefined
    if (!checkpoint) {
      signal.throwIfAborted()
      body = submitBody({ ...payload, config }, mask)
      await controls.beforeSubmit()
    }

    for (;;) {
      signal.throwIfAborted()
      const target = checkpoint ? new URL(checkpoint.url) : endpoint
      const headers: Record<string, string> = {}
      if (checkpoint?.type !== 'download') headers.Authorization = 'Bearer ' + config.apiKey
      if (!checkpoint && typeof body === 'string') headers['Content-Type'] = 'application/json'
      let response: Response
      try {
        response = await fetchModel(config, target.href, {
          method: checkpoint ? 'GET' : 'POST', headers, body: checkpoint ? undefined : body,
          signal, redirect: 'error', credentials: 'omit', cache: 'no-store'
        })
      } catch {
        signal.throwIfAborted()
        throw new ProviderUnconfirmed('无法连接模型服务或连接已中断', taskId)
      }
      signal.throwIfAborted()
      if (!response.ok) {
        // Never pass through provider error bodies, credentials or signed URLs.
        void response.body?.cancel().catch(() => {})
        // A signed download can expire while the app is closed. Ask the
        // original service for a fresh URL once, without re-submitting.
        if (!refreshed && checkpoint?.type === 'download' && checkpoint.pollUrl && [401, 403, 404, 410].includes(response.status)) {
          refreshed = true
          checkpoint = checkedLink({ type: 'poll', url: checkpoint.pollUrl, taskId }, endpoint, endpoint, config.apiKey)
          await controls.checkpoint(checkpoint)
          continue
        }
        if (!checkpoint && [400, 401, 402, 403, 404, 405, 413, 415, 422, 429].includes(response.status)) {
          throw new ProviderRejected(`模型服务拒绝请求（HTTP ${response.status}），请检查配置、额度和请求参数`)
        }
        throw new ProviderUnconfirmed(`模型服务请求未完成（HTTP ${response.status}）`, taskId)
      }
      if (checkpoint?.type === 'download') {
        const bytes = await response.arrayBuffer().catch(() => { throw new ProviderUnconfirmed('下载生成图片时连接中断', taskId) })
        signal.throwIfAborted()
        return imageResult(Buffer.from(bytes), signal, taskId)
      }
      const result = readResult(await response.json().catch(() => null), config.apiKey)
      signal.throwIfAborted()
      taskId ??= result.taskId
      const { status, b64, url } = result
      if (status && ['failed', 'error', 'cancelled', 'canceled', 'rejected'].includes(status)) {
        throw new ProviderTerminalFailure('模型服务已报告任务失败或取消', taskId)
      }
      if (b64) return imageResult(Buffer.from(b64.replace(/^data:image\/[\w.+-]+;base64,/, ''), 'base64'), signal, taskId)
      const poll = result.poll ?? (response.status === 202 ? response.headers.get('Operation-Location') ?? response.headers.get('Location') : undefined)
      const pending = response.status === 202 || status && ['pending', 'waiting', 'running', 'queued', 'processing', 'in_progress', 'submitted'].includes(status)
      const finished = status && ['done', 'completed', 'succeeded', 'success'].includes(status)
      let next: ProviderCheckpoint
      if (url) next = { type: 'download', url, taskId, ...(checkpoint?.type === 'poll' && { pollUrl: target.href }) }
      else if (!finished && (poll || pending && checkpoint)) {
        next = { type: 'poll', url: poll || target.href, taskId, progress: result.progress ?? checkpoint?.progress }
      } else {
        throw new ProviderUnconfirmed('模型服务未返回图片或可查询的任务地址', taskId)
      }
      next = checkedLink(next, target, endpoint, config.apiKey)
      if (!checkpoint || next.url !== checkpoint.url || next.type !== checkpoint.type ||
        next.taskId !== checkpoint.taskId || next.progress !== checkpoint.progress) await controls.checkpoint(next)
      checkpoint = next
      if (checkpoint.type === 'poll') {
        const retrySeconds = Number(response.headers.get('Retry-After'))
        const ms = retrySeconds > 0 ? Math.min(600_000, retrySeconds * 1000) : pollIntervalMs
        await wait(ms, undefined, { signal })
      }
    }
  }
}
