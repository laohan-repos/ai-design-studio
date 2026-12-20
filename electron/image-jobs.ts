import { createHash, randomUUID } from 'node:crypto'
import { loadImage } from '@napi-rs/canvas'
import { z } from 'zod'
import { imageJobInput, type ImageJob, type ImageJobPreview, type ImageJobSpec } from '../src/lib/image-jobs'
import { posterId } from '../src/lib/poster'
import { normalizeModelConfig } from '../src/lib/models'
import type { McpWorkspaceChange, ModelConfig } from '../src/types'
import type { StudioDatabase } from './database'
import type { PosterService } from './poster-service'
import type { DesignTools } from './design-editing'
import { layerContext } from './editor-context'
import { describeJob, type JobRecord } from './image-job-store'
import { ProviderRejected, ProviderTerminalFailure, ProviderUnconfirmed, type createImageProvider } from './image-provider'

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const modelHash = ({ id, provider, baseUrl, model, taskType }: ModelConfig) => hash([id, provider, baseUrl, model, taskType])
const attemptNumber = z.number().int().positive()
const capacity = 2
type Actor = ImageJob['actor']
type Run = { id: string; attempt: number; signal: AbortSignal }
type Options = {
  provider: ReturnType<typeof createImageProvider>
  posters: PosterService
  designs: DesignTools
  publish(change: McpWorkspaceChange): void
  changed(): void
}
class LocalFailure extends Error {}
class Stopped extends Error {}

async function previewImage(src: string): Promise<ImageJobPreview> {
  const image = await loadImage(Buffer.from(src.slice(src.indexOf(',') + 1), 'base64'))
  return { src, width: image.width, height: image.height }
}

export class ImageJobs {
  private active = new Map<string, AbortController>()
  private applying = new Map<string, Promise<ImageJob>>()
  private started = false
  private closed = false
  private readonly store

  constructor(private db: StudioDatabase, private options: Options) {
    this.store = db.imageJobs
  }

  async start() {
    if (this.started) return
    this.started = true
    await this.store.recover()
    this.wake()
  }

  // A shutdown is not a user cancellation. Leave the durable phase intact
  // so recovery can distinguish unsent work, GETs and ambiguous submissions.
  close() {
    this.closed = true
    for (const controller of this.active.values()) controller.abort()
  }

  get(id: string) { return describeJob(this.store.get(posterId.parse(id))) }
  list() { return this.store.list() }
  get paused() { return this.store.paused }

  async setPaused(paused: boolean) {
    await this.store.setPaused(z.boolean().parse(paused))
    this.wake()
    return { paused: this.paused }
  }

  private config(input: ImageJobSpec, modelId = input.modelId) {
    const taskType = input.kind === 'generate' ? 'text-to-image' : 'image-to-image'
    const saved = this.db.listModels().find(m => m.taskType === taskType && (!modelId || modelId === m.id))
    if (!saved?.apiKey.trim() || !saved.model.trim()) throw new LocalFailure('请先保存可用的模型配置和 API Key')
    return normalizeModelConfig(saved)
  }

  private target(input: ImageJobSpec) {
    if (input.kind === 'generate') {
      const canvas = this.db.listCanvases(false).find(c => c.id === input.canvasId)
      if (!canvas) throw new LocalFailure('目标画布不存在')
      return { canvasId: canvas.id, targetName: canvas.name }
    }
    const id = input.artworkId
    if (input.kind === 'redraw' && input.design) {
      const design = this.db.designs.summary(id)
      return { canvasId: design.canvasId, designId: id, targetName: design.name }
    }
    const artwork = this.db.getArtworkReference(id)
    if (!artwork) throw new LocalFailure('目标图片不存在')
    if (input.kind === 'version' && !this.db.listArtworkVersionMetadata(id).some(v => v.id === input.versionId)) {
      throw new LocalFailure('来源版本已变更，请重新选择')
    }
    return { canvasId: artwork.canvasId, artworkId: id, targetName: artwork.title.slice(0, 80) }
  }

  private checkSelection(input: ImageJobSpec) {
    if (input.kind !== 'redraw' || !input.expectedSelectionId) return
    const view = input.design && this.options.designs.selection?.(input.artworkId)
    const selection = view && layerContext(view, this.db.designs.getPoster(input.artworkId)).selection
    if (!selection || selection.layerId !== input.layerId || selection.selectionId !== input.expectedSelectionId ||
        hash(selection.mask) !== hash(input.selection)) throw new LocalFailure('选区已发生变化，请重新读取当前选区')
  }

  async submit(data: unknown, actor: Actor) {
    const { requestId, ...rest } = z.object({ requestId: posterId.optional() }).passthrough().parse(data)
    const input = imageJobInput.parse(rest)
    const fingerprint = hash(input)
    // Old MCP clients omitted requestId. Give an identical legacy request the
    // same durable receipt. A distinct paid generation needs a new explicit ID.
    const key = requestId ? hash(['request', requestId]) : hash(['legacy', fingerprint])
    const result = await this.store.submit(key, fingerprint, () => {
      const model = this.config(input)
      const target = this.target(input)
      this.checkSelection(input)
      const now = Date.now()
      return { input, modelId: model.id, modelHash: modelHash(model), info: {
        jobId: 'job:' + randomUUID(), actor, ...target, kind: input.kind, status: 'queued', phase: 'queued', attempt: 1,
        createdAt: now, updatedAt: now, model: model.model, prompt: input.prompt, submitted: false,
        ...(input.kind === 'redraw' && { layerId: input.layerId, revision: input.revision, applied: false })
      } }
    })
    this.wake()
    return result
  }

  async cancel(id: string, attempt: number) {
    posterId.parse(id)
    attemptNumber.parse(attempt)
    const record = await this.store.update(id, job => {
      if (job.info.attempt !== attempt) throw new Error('任务已重试，请刷新后再取消')
      if (!describeJob(job).canCancel) return
      job.info.status = job.info.phase = 'cancelled'
    })
    if (record.info.status === 'cancelled') this.active.get(id)?.abort()
    this.wake()
    return describeJob(record)
  }

  async retry(id: string, attempt: number, confirmCharge = false) {
    posterId.parse(id)
    attemptNumber.parse(attempt)
    const record = await this.store.update(id, job => {
      // The observed attempt is the idempotency key for a retry. A delayed
      // double-click cannot dispatch another attempt, even after a fast error.
      if (job.info.attempt > attempt) return
      const state = describeJob(job)
      if (state.attempt !== attempt || !state.canRetry) throw new Error('当前任务不能重试')
      if (state.requiresConfirmation && confirmCharge !== true) throw new Error('此前的请求可能已扣费，请核对后明确确认再次提交')
      if (!job.checkpoint && !job.received) {
        this.target(job.input)
        job.info.submitted = false
        delete job.rejected
        delete job.info.progress
        delete job.info.providerTaskId
        this.store.setBasis(id)
      }
      job.info.attempt++
      job.info.status = job.info.phase = 'queued'
      delete job.info.error
    })
    this.wake()
    return describeJob(record)
  }

  async preview(id: string): Promise<ImageJobPreview> {
    const job = this.get(id)
    if (job.status !== 'completed') throw new Error('该任务还没有可预览的结果')
    const cached = this.store.preview(id)
    if (cached) return cached
    const source = job.artworkId && job.versionId && this.db.getArtworkSource(job.artworkId, job.versionId)
    if (!source) throw new Error('图片或版本已删除')
    return previewImage('data:' + source.mime + ';base64,' + source.bytes.toString('base64'))
  }

  private editor(design: boolean) { return design ? this.options.designs.editor : this.options.posters }

  async apply(id: string, actor: Actor) {
    const job = this.get(id)
    const pending = this.applying.get(id)
    if (pending) return pending
    const check = () => {
      if (!job.designId) return
      const view = this.options.designs.selection?.(job.designId)
      if (view?.pendingLayerId === job.layerId || view?.designExclusive || (actor === 'ai' && view?.manualTakeover)) {
        throw new Error('用户正在修改目标，请完成后再应用重绘')
      }
    }
    const action = this.store.apply(id, actor === 'ai' ? actor : job.actor, check,
      patch => this.editor(!!job.designId).applyBackgroundRegion(patch))
    this.applying.set(id, action)
    try { return await action }
    finally { this.applying.delete(id); this.notify() }
  }

  private notify() {
    if (!this.closed) this.options.changed()
  }

  private wake() {
    if (!this.started || this.closed) return
    this.notify()
    if (this.active.size >= capacity) return
    for (const id of this.store.queued(capacity)) {
      if (this.active.has(id)) continue
      const controller = new AbortController()
      this.active.set(id, controller)
      void this.run(id, controller.signal).then(() => {
        this.active.delete(id)
        this.wake()
      }, () => {
        // A write failure can also prevent recording the error. Never spin
        // re-submitting a request whose durable state could not be checked.
        this.active.delete(id)
        if (controller.signal.aborted) this.wake()
        else if (!this.closed) console.error('无法更新后台任务，请检查本地存储')
      })
      if (this.active.size >= capacity) break
    }
  }

  private async update(run: Run, change: (job: JobRecord) => void) {
    const job = await this.store.update(run.id, job => {
      if (this.closed || run.signal.aborted || job.info.attempt !== run.attempt || job.info.status !== 'running') throw new Stopped()
      change(job)
    })
    this.notify()
    return job
  }

  private async run(id: string, signal: AbortSignal) {
    const record = await this.store.update(id, job => {
      if (this.closed || signal.aborted || job.info.status !== 'queued') return
      job.info.status = 'running'
      job.info.phase = job.received ? 'saving' : job.checkpoint?.type === 'poll' ? 'polling'
        : job.checkpoint ? 'downloading' : 'preparing'
    })
    if (record.info.status !== 'running' || signal.aborted) return
    this.notify()
    const run = { id, attempt: record.info.attempt, signal }
    try {
      if (!record.received) await this.receive(run, record)
      signal.throwIfAborted()
      await this.save(run, record)
    } catch (error) {
      if (signal.aborted || this.closed || error instanceof Stopped) return
      await this.update(run, job => {
        const { info } = job
        if (error instanceof ProviderTerminalFailure) delete job.checkpoint
        if (error instanceof ProviderRejected && !job.checkpoint) job.rejected = true
        if ((error instanceof ProviderUnconfirmed || error instanceof ProviderTerminalFailure) && error.taskId) info.providerTaskId = error.taskId
        const unknown = info.submitted && !job.received && !job.checkpoint && !job.rejected && !(error instanceof ProviderTerminalFailure)
        info.status = info.phase = unknown ? 'uncertain' : 'failed'
        info.error = error instanceof LocalFailure || error instanceof ProviderRejected || error instanceof ProviderTerminalFailure ||
          error instanceof ProviderUnconfirmed ? error.message
          : job.received ? '结果已收到，本地保存失败。重试只会处理已收到的图片。'
            : job.checkpoint ? '查询或下载中断。重试将继续获取原任务的结果。'
              : unknown ? '无法确认模型服务是否已收到请求，请先核对结果或账单。' : '准备失败，请检查模型、来源和选区。'
      })
    }
  }

  private async receive(run: Run, record: JobRecord) {
    const { input, modelId, checkpoint } = record
    const config = this.config(input, modelId)
    if (modelHash(config) !== record.modelHash) throw new LocalFailure('模型或服务地址已更改，请恢复原配置后重试')
    let image: string | undefined, mask: Buffer | undefined, basis: Buffer | undefined
    let validate: (() => void) | undefined
    if (!checkpoint && input.kind === 'version') {
      const source = this.db.getArtworkSource(input.artworkId, input.versionId)
      if (!source) throw new LocalFailure('找不到输入图片版本')
      image = 'data:' + source.mime + ';base64,' + source.bytes.toString('base64')
    }
    if (!checkpoint && input.kind === 'redraw') {
      try {
        const prepared = await this.editor(input.design).prepareBackgroundRegion({ ...input, mode: 'redraw' }, run.signal)
        image = 'data:image/png;base64,' + prepared.image.toString('base64')
        mask = prepared.mask
        basis = prepared.basis
        validate = prepared.validate
      } catch { throw new LocalFailure('选区、来源或目标图层已变化，请检查后重新创建局部重绘') }
    }
    const settings = input.kind === 'redraw' ? { size: '1024x1024', quality: 'medium' as const } : input
    const result = await this.options.provider({
      config, image, prompt: input.prompt, size: settings.size, quality: settings.quality, count: 1
    }, mask, {
      signal: run.signal, resume: checkpoint,
      beforeSubmit: async () => {
        const state = await this.update(run, job => {
          if (job.info.submitted) throw new Stopped()
          if (this.store.paused) {
            job.info.status = job.info.phase = 'queued'
            return
          }
          const current = this.config(input, modelId)
          if (modelHash(current) !== record.modelHash || current.apiKey !== config.apiKey) {
            throw new LocalFailure('准备期间模型配置已更改，请检查配置后重试')
          }
          this.target(input)
          validate?.()
          if (basis) this.store.setBasis(run.id, basis)
          job.info.submitted = true
          job.info.phase = 'submitting'
        })
        if (!state.info.submitted) throw new Stopped()
      },
      checkpoint: async value => {
        await this.update(run, job => {
          job.checkpoint = value
          job.info.phase = value.type === 'poll' ? 'polling' : 'downloading'
          job.info.providerTaskId = value.taskId
          job.info.progress = value.progress
        })
      }
    })
    await this.update(run, job => {
      this.store.setOutput(run.id, result)
      job.received = true
      job.info.phase = 'saving'
      delete job.checkpoint
    })
  }

  private async save(run: Run, record: JobRecord) {
    const { input, info } = record
    const { src, basis } = this.store.output(run.id)
    if (input.kind === 'redraw') {
      if (!basis) throw new Error('缺少局部重绘的原始画面')
      const bytes = Buffer.from(src.slice(src.indexOf(',') + 1), 'base64')
      const { patch, src: preview, width, height, revision } = await this.editor(input.design).finishBackgroundRegion(basis, bytes, run.signal)
      run.signal.throwIfAborted()
      await this.store.finishPreview(run.id, run.attempt, { src: preview, width, height, revision }, patch)
    } else if (this.db.getCanvasArtworkCount(info.canvasId) === undefined ||
      (input.kind === 'version' && !this.db.getArtworkReference(input.artworkId))) {
      const preview = await previewImage(src)
      run.signal.throwIfAborted()
      await this.store.finishPreview(run.id, run.attempt, preview)
    } else if (input.kind === 'version') {
      const { artworkId, prompt } = input
      await this.db.saveArtworkVersion({ artworkId, id: randomUUID(), prompt, src, createdAt: Date.now() }, undefined, undefined, info)
      this.options.publish({ type: 'artwork_versions_changed', artworkId })
    } else {
      const result = await this.db.addArtwork({ canvasId: info.canvasId, prompt: input.prompt, src }, info)
      this.options.publish({ type: 'artwork_created', result })
    }
  }
}
