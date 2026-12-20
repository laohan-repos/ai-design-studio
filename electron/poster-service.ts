import { createHash, randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadImage, type Canvas } from '@napi-rs/canvas'
import type { EditorHistory, EditorPosterHistoryEdit } from '../src/lib/editor-history'
import { layerKey, overlaps } from '../src/lib/design-changes'
import { initialContent, posterEdit, posterId, posterMaskPreviewInput, posterOutput, posterSizes, posterTransformPreview, resizePoster, shiftPosterCanvas } from '../src/lib/poster'
import type { PosterContent, PosterDocument, PosterImage, PosterImageLayer, PosterLayerMask, PosterLayerMaskPreview, PosterMaskLayerId, PosterOperation, PosterOutput, PosterTransformPreview, PosterTransformPlanes } from '../src/lib/poster'
import { maxPosterImageLayers, maxPosterTextLayers, posterMaskStrokeLimit, posterMaxPixels } from '../src/lib/poster-limits'
import {
  posterPixelInput, posterPixelPaintInput, posterRegionInput,
  type PosterPixelInput, type PosterPixelLayer, type PosterPixelTileWrite, type PosterPixelView, type PosterRegionPreview
} from '../src/lib/poster-pixels'
import type { McpWorkspaceChange } from '../src/types'
import type { StoredPoster, StudioDatabase } from './database'
import { prepareLayer, prepareSubject, renderLayerMaskPreview, renderPoster, renderTransformPlanes, sourceThumbnail } from './poster-render'
import { encodePreviewPng } from './preview-png'
import { PosterPreviewCache } from './poster-preview-cache'
import { composeStoredPixels, editPosterPixelRegion, paintPosterPixels, pixelPatch, type PixelPatch } from './poster-pixel-render'
import { readBackgroundPatch, regionBuffer, renderRegionWork, type RegionWork, type RegionOutput } from './poster-region-render'
import type { RegionReply } from './poster-region-worker'

const transformTarget = posterTransformPreview.pick({ layerId: true, revision: true })
const previewMaxSide = 800

// A mask can contain thousands of points. Keep cache keys independent of
// the length of a brush session.
function previewKey(...parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

// Only the selected layer's placement and appearance are applied in the UI.
// Its source, pixels and mask, and the entire rest of the stack must match.
function planeKey({ artworkId, sourceVersionId, content }: StoredPoster, size: PosterOutput['size'], layerId: PosterTransformPreview['layerId']) {
  if (content.background.type === 'image' && !content.background.versionId) return
  const stack = layerId === 'subject'
    ? { ...content, subject: { visible: content.subject.visible }, shadow: undefined }
    : { ...content, imageLayers: content.imageLayers.map(item => `image:${item.id}` === layerId
      ? { id: item.id, artworkId: item.artworkId, versionId: item.versionId, visible: item.visible } : item) }
  return previewKey(artworkId, sourceVersionId, size, layerId, stack)
}

function describe({ artworkId, sourceVersionId, revision, content }: StoredPoster, history: EditorHistory): PosterDocument {
  return { artworkId, sourceVersionId, revision, ...content, canUndo: history.cursor > 0 }
}

type LayerSettings = ImageSettings & { stretch?: boolean }

function layerEditLabel(settings: LayerSettings, previous: LayerSettings | undefined, fallback: string) {
  if (settings.rotation !== undefined && settings.rotation !== (previous?.rotation ?? 0)) return '旋转图层'
  const changed = (key: keyof ImageSettings) => settings[key] !== undefined && settings[key] !== previous?.[key]
  const width = changed('width')
  const height = changed('height')
  if ((settings.stretch !== undefined && settings.stretch !== Boolean(previous?.stretch)) ||
    (settings.stretch && (width || height)) || (previous && width !== height)) return '拉伸图层'
  if (width || height || changed('x') || changed('y')) return '移动或缩放图层'
  if (changed('opacity')) return '调整不透明度'
  if (changed('visible')) return settings.visible ? '显示图层' : '隐藏图层'
  return fallback
}

function describePosterOperation(operation: PosterOperation, content: PosterContent): EditorPosterHistoryEdit {
  switch (operation.op) {
    case 'set_mask':
      return { kind: 'mask', label: { none: '移除蒙版', edge_color: '去纯色背景', polygon: '主体描边蒙版' }[operation.mask.type] }
    case 'set_layer_mask':
      return { kind: 'mask', label: !operation.base ? '移除蒙版' : operation.base.type === 'selection' ? '选区转蒙版' : '添加蒙版' }
    case 'paint_layer_mask':
      return { kind: 'mask', label: operation.stroke.mode === 'hide' ? '画笔隐藏' : '画笔恢复' }
    case 'set_subject':
      return { kind: 'layers', label: layerEditLabel(operation.subject, content.subject, '调整主体属性') }
    case 'set_image':
      return { kind: 'layers', label: layerEditLabel(operation.layer, content.imageLayers.find(layer => layer.id === operation.layerId), '编辑图片图层') }
    default:
      return { kind: 'layers', label: {
        set_size: '调整图像尺寸', set_canvas_size: '调整画布尺寸', set_background: '更换背景', set_shadow: '调整接触阴影',
        upsert_text: '编辑文字图层', remove_text: '移除文字图层', add_image: '添加图片图层',
        remove_image: '移除图片图层', reorder_layers: '调整图层顺序'
      }[operation.op] }
  }
}

function describePosterEdit(operations: PosterOperation[], content: PosterContent): EditorPosterHistoryEdit {
  const changes = operations.map(operation => describePosterOperation(operation, content))
  const first = changes[0]
  if (changes.length === 1) return first
  const kind = changes.every(change => change.kind === 'mask') ? 'mask' : 'layers'
  const label = changes.every(change => change.label === first.label) ? first.label : kind === 'mask' ? '批量编辑蒙版' : '批量编辑海报'
  return { kind, label: `${label}（${changes.length} 项）` }
}

const revealedMask: PosterLayerMask = { base: { type: 'reveal' }, strokes: [] }
const pngDataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`
const regionDraftLifetime = 5 * 60_000
const maxRegionDrafts = 8

type RegionEdit = {
  target: PosterPixelInput
  sourceKey: string
  sourceHash?: string
  patch: PixelPatch
  label: string
}
type RegionDraft = RegionEdit & {
  expiresAt: number
  saving?: Promise<PosterDocument>
  saved?: PosterDocument
}

function regionSourceKey(poster: StoredPoster, layerId: PosterMaskLayerId) {
  const { content, sourceArtworkId, sourceVersionId } = poster
  return previewKey(sourceArtworkId, sourceVersionId, content.width, content.height, layerKey(content, layerId))
}

async function processRegion(work: RegionWork, signal?: AbortSignal): Promise<RegionOutput> {
  signal?.throwIfAborted()
  // Non-Electron callers use the same renderer in-process. Electron keeps
  // rasterization and large image encodes off its main IPC thread.
  if (!process.versions.electron) return renderRegionWork(work)
  const { default: worker } = await import('./poster-region-worker?nodeWorker')
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const task = worker({ workerData: work })
    const abort = () => {
      reject(new Error('已取消局部重绘'))
      void task.terminate()
    }
    signal?.addEventListener('abort', abort, { once: true })
    task.once('message', (reply: RegionReply) => {
      if (reply.ok) resolve(reply.result)
      else reject(new Error(reply.message))
    })
    task.once('error', () => reject(new Error('无法启动局部重绘处理进程')))
    task.once('exit', () => {
      signal?.removeEventListener('abort', abort)
      reject(new Error('局部重绘处理进程提前退出'))
    })
  })
}

function existingLayerMask(content: PosterContent, id: PosterMaskLayerId): PosterLayerMask | undefined {
  return content.layerMasks?.[id] ?? (id === 'subject' && content.mask.type !== 'none'
    ? { base: { type: 'legacy', mask: content.mask }, strokes: [] }
    : undefined)
}

function clearLayerMask(content: PosterContent, id: PosterMaskLayerId) {
  if (content.layerMasks) delete content.layerMasks[id]
}

function clearLayerPixels(content: PosterContent, id: PosterMaskLayerId) {
  if (content.pixelLayers) delete content.pixelLayers[id]
}

type ImageSettings = Extract<PosterOperation, { op: 'set_image' }>['layer']

function setImageLayer(layers: PosterImageLayer[], id: string, settings: ImageSettings) {
  const index = layers.findIndex(layer => layer.id === id)
  if (index < 0) throw new Error('找不到图片图层')
  const updated = [...layers]
  const changes = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined))
  updated[index] = { ...layers[index], ...changes }
  return updated
}

export type PosterStorage = Pick<StudioDatabase, 'getPoster' | 'getArtworkSource' | 'getPosterLayerBytes' |
  'savePoster' | 'getPosterPixelTiles' | 'getEditorHistory' | 'navigateEditorHistory'> & {
    changesSince?(id: string, revision: number): string[]
  }

export class PosterService {
  private previewCache = new PosterPreviewCache()
  private lastPlanes?: { key: string; value: PosterTransformPlanes }
  private preparedSubject?: { key: string; result: ReturnType<typeof prepareSubject> }
  private regionDrafts = new Map<string, RegionDraft>()

  constructor(
    private database: PosterStorage,
    private exportDirectory: string,
    private onChange: (poster: PosterDocument) => void,
    private publish?: (change: McpWorkspaceChange) => void,
    private generateRegion?: (modelId: string, prompt: string, image: Buffer, mask: Buffer) => Promise<Buffer>
  ) {}

  private requirePoster(artworkId: string, revision?: number) {
    const poster = this.database.getPoster(posterId.parse(artworkId))
    if (!poster) throw new Error('这张图还没有海报，请先创建或打开海报')
    if (revision !== undefined && revision !== poster.revision) throw new Error('海报已更新，请读取最新版本后再编辑')
    return poster
  }

  private source(artworkId: string, versionId?: string) {
    const source = this.database.getArtworkSource(artworkId, versionId)
    if (!source) throw new Error('找不到指定的图片或版本')
    return source
  }

  private layerBytes(posterId: string, layer: { artworkId: string; versionId?: string; name?: string }) {
    const bytes = this.database.getPosterLayerBytes(posterId, layer.artworkId, layer.versionId)
    if (!bytes) {
      const label = layer.name ? `图层「${layer.name}」` : 'type' in layer ? '背景图' : '主体'
      throw new Error(`海报缺少${label}的源文件，请替换或移除后再导出`)
    }
    return bytes
  }

  private async addImageLayer(content: PosterContent, { layerId, artworkId, versionId }: Extract<PosterOperation, { op: 'add_image' }>) {
    if (content.imageLayers.length >= maxPosterImageLayers) throw new Error(`每张海报最多支持 ${maxPosterImageLayers} 个新增图片图层`)
    if (content.imageLayers.some(layer => layer.id === layerId)) throw new Error('图片图层 ID 已存在')
    const source = this.source(artworkId, versionId)
    const image = await loadImage(source.bytes).catch(() => { throw new Error('无法读取图片，请使用 PNG、JPEG 或 WebP') })
    if (!image.width || !image.height) throw new Error('图片尺寸无效')
    const scale = Math.min(1, content.width * 0.45 / image.width, content.height * 0.45 / image.height)
    const width = Math.max(1, Math.round(image.width * scale))
    const height = Math.max(1, Math.round(image.height * scale))
    content.imageLayers.push({
      id: layerId, artworkId, versionId: source.versionId,
      name: source.prompt.trim().slice(0, 80) || '图片',
      x: Math.round((content.width - width) / 2), y: Math.round((content.height - height) / 2),
      width, height, opacity: 1, visible: true
    })
    content.layerOrder.push(`image:${layerId}`)
  }

  private subjectBytes(poster: StoredPoster) {
    if (!poster.sourceArtworkId) return this.source(poster.artworkId, poster.sourceVersionId).bytes
    return this.layerBytes(poster.artworkId, { artworkId: poster.sourceArtworkId, versionId: poster.sourceVersionId })
  }

  private async getPreparedSubject(poster: StoredPoster, mask: PosterContent['mask'], replacement?: PosterLayerMask,
    pixels?: PosterPixelLayer) {
    const { artworkId, sourceVersionId } = poster
    const key = previewKey(artworkId, sourceVersionId, mask, replacement, pixels)
    if (this.preparedSubject?.key === key) return this.preparedSubject.result
    const bytes = this.subjectBytes(poster)
    const result = (async () => {
      const edited = pixels && await composeStoredPixels(bytes, pixels, this.database.getPosterPixelTiles(artworkId, Object.values(pixels.tiles)))
      return prepareSubject(bytes, mask, replacement, edited)
    })()
    const prepared = { key, result }
    this.preparedSubject = prepared
    void prepared.result.catch(() => { if (this.preparedSubject === prepared) this.preparedSubject = undefined })
    return prepared.result
  }

  private layerReference(poster: StoredPoster, content: PosterContent, id: PosterMaskLayerId) {
    if (id === 'subject') return { artworkId: poster.sourceArtworkId ?? poster.artworkId, versionId: poster.sourceVersionId }
    if (id === 'background') {
      if (content.background.type !== 'image') throw new Error('只有图片背景支持此操作')
      return content.background
    }
    const layer = content.imageLayers.find(item => `image:${item.id}` === id)
    if (!layer) throw new Error('找不到图片图层')
    return layer
  }

  private async pixelSnapshot(input: PosterPixelInput, baseline?: PosterContent) {
    const poster = this.requirePoster(input.artworkId, input.revision)
    if (baseline) poster.content = baseline
    return this.snapshotLayer(poster, input.layerId)
  }

  private layerSnapshotBytes(poster: StoredPoster, layerId: PosterMaskLayerId) {
    const reference = this.layerReference(poster, poster.content, layerId)
    const source = this.layerBytes(poster.artworkId, reference)
    const layer = poster.content.pixelLayers?.[layerId]
    const tiles = this.database.getPosterPixelTiles(poster.artworkId, Object.values(layer?.tiles ?? {}))
    return { source, layer, tiles }
  }

  private async snapshotLayer(poster: StoredPoster, layerId: PosterMaskLayerId) {
    const { source, layer, tiles } = this.layerSnapshotBytes(poster, layerId)
    const original = await loadImage(source)
    const canvas = await composeStoredPixels(original, layer, tiles)
    return { poster, original, canvas, layer }
  }

  private async pixelView(canvas: Canvas, revision: number): Promise<PosterPixelView> {
    return { src: pngDataUrl(await sourceThumbnail(canvas, 1000)), width: canvas.width, height: canvas.height, revision }
  }

  async inspectLayerPixels(input: unknown): Promise<PosterPixelView> {
    const target = posterPixelInput.parse(input)
    const { canvas } = await this.pixelSnapshot(target)
    return this.pixelView(canvas, target.revision)
  }

  async paintLayerPixels(input: unknown): Promise<PosterDocument> {
    const { poster, change, tiles } = await this.preparePaint(input)
    return this.commit(poster, change, tiles)
  }

  async preparePaint(input: unknown, baseline?: PosterContent) {
    const { stroke, ...target } = posterPixelPaintInput.parse(input)
    const { poster, original, canvas, layer } = await this.pixelSnapshot(target, baseline)
    const rect = paintPosterPixels(canvas, stroke)
    const patch = await pixelPatch(canvas, original, rect, layer)
    return this.preparePixelPatch(poster, target.layerId, patch, { brush: '画笔', eraser: '橡皮擦', clone: '仿制图章' }[stroke.type])
  }

  // A generated patch replaces source-space tiles. Reuse it only when every
  // intervening edit is known to concern other layers. A default poster has
  // no such journal and still requires an exact revision match.
  private regionPoster(target: PosterPixelInput, sourceKey?: string, sourceHash?: string) {
    const { artworkId, layerId, revision } = target
    const poster = this.requirePoster(artworkId)
    if (poster.revision !== revision && (!this.database.changesSince || revision > poster.revision ||
      overlaps([layerId], this.database.changesSince(artworkId, revision)))) {
      throw new Error('海报已更新，请重新预览局部编辑')
    }
    if (sourceKey && sourceKey !== regionSourceKey(poster, layerId)) throw new Error('图层已更新，请重新预览局部编辑')
    // Some imported backgrounds follow another artwork's current version.
    // Their pixels can change without advancing the poster revision.
    if (sourceHash) {
      const source = this.layerBytes(artworkId, this.layerReference(poster, poster.content, layerId))
      if (createHash('sha256').update(source).digest('hex') !== sourceHash) throw new Error('图层来源已更新，请重新预览局部编辑')
    }
    return poster
  }

  async prepareBackgroundRegion(input: unknown, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const request = posterRegionInput.parse(input)
    if (request.mode !== 'redraw') throw new Error('请选择局部重绘')
    const target = posterPixelInput.parse(request)
    const poster = this.regionPoster(target)
    const snapshot = this.layerSnapshotBytes(poster, target.layerId)
    const sourceKey = regionSourceKey(poster, target.layerId)
    const sourceHash = createHash('sha256').update(snapshot.source).digest('hex')
    const result = await processRegion({ type: 'prepare', selection: request.selection,
      snapshot: { ...snapshot, target, sourceKey, sourceHash } }, signal)
    if (!('basis' in result)) throw new Error('局部重绘准备失败')
    // Check once on return and again in the job queue's before-submit
    // transaction. A layer can change while the write waits its turn.
    const validate = () => {
      signal?.throwIfAborted()
      this.regionPoster(target, sourceKey, sourceHash)
    }
    validate()
    return { image: regionBuffer(result.image), mask: regionBuffer(result.mask), basis: regionBuffer(result.basis), validate }
  }

  async finishBackgroundRegion(basis: Buffer, generated: Buffer, signal?: AbortSignal) {
    const result = await processRegion({ type: 'finish', basis, generated }, signal)
    signal?.throwIfAborted()
    if (!('patch' in result)) throw new Error('局部重绘合成失败')
    return { ...result, patch: regionBuffer(result.patch) }
  }

  async applyBackgroundRegion(patch: Buffer) {
    return this.commitRegion({ ...readBackgroundPatch(patch), label: '局部重绘' })
  }

  async previewLayerRegion(input: unknown): Promise<PosterRegionPreview> {
    const target = posterRegionInput.parse(input)
    const region = target.mode === 'remove'
      ? { mode: 'remove', selection: target.selection } as const
      : { mode: 'redraw', selection: target.selection,
          generate: (image: Buffer, mask: Buffer) => {
            if (!this.generateRegion) throw new Error('尚未配置局部重绘模型')
            return this.generateRegion(target.modelId, target.prompt, image, mask)
          } } as const
    const poster = this.regionPoster(target)
    const sourceKey = regionSourceKey(poster, target.layerId)
    const { original, canvas, layer } = await this.snapshotLayer(poster, target.layerId)
    const rect = await editPosterPixelRegion(canvas, region)
    const patch = await pixelPatch(canvas, original, rect, layer)
    const view = await this.pixelView(canvas, target.revision)
    const { artworkId, layerId, revision } = target
    this.regionPoster(target, sourceKey)
    const now = Date.now()
    for (const [id, draft] of this.regionDrafts) {
      if (!draft.saving && (draft.expiresAt <= now || this.regionDrafts.size >= maxRegionDrafts)) this.regionDrafts.delete(id)
    }
    if (this.regionDrafts.size >= maxRegionDrafts) throw new Error('正在保存其他局部编辑，请稍候重试')
    const draftId = randomUUID()
    this.regionDrafts.set(draftId, {
      target: { artworkId, layerId, revision }, sourceKey, patch,
      expiresAt: now + regionDraftLifetime, label: target.mode === 'remove' ? '移除物体' : '局部重绘'
    })
    return { ...view, draftId }
  }

  async saveLayerRegion(draftId: unknown): Promise<PosterDocument> {
    const draft = this.regionDrafts.get(posterId.parse(draftId))
    if (!draft || (!draft.saving && draft.expiresAt <= Date.now())) throw new Error('局部编辑预览已过期，请重新预览')
    if (draft.saved) return draft.saved
    if (draft.saving) return draft.saving
    draft.saving = this.commitRegion(draft)
    try {
      draft.saved = await draft.saving
      draft.patch.writes.length = 0
      return draft.saved
    } finally { draft.saving = undefined }
  }

  private async commitRegion(draft: RegionEdit) {
    for (let attempt = 0; ; attempt++) {
      const poster = this.regionPoster(draft.target, draft.sourceKey, draft.sourceHash)
      const prepared = this.preparePixelPatch(poster, draft.target.layerId, draft.patch, draft.label)
      try {
        return await this.commit(prepared.poster, prepared.change, prepared.tiles)
      } catch (error) {
        // A sibling commit may have won the storage transaction. Revalidate
        // the original revision and rebuild the document, never rerun the model.
        if (!this.database.changesSince || attempt >= 2 || this.requirePoster(poster.artworkId).revision === poster.revision) throw error
      }
    }
  }

  private preparePixelPatch(poster: StoredPoster, layerId: PosterMaskLayerId, patch: PixelPatch, label: string) {
    const pixelLayers = { ...poster.content.pixelLayers }
    if (Object.keys(patch.layer.tiles).length) pixelLayers[layerId] = patch.layer
    else delete pixelLayers[layerId]
    const content = { ...poster.content, pixelLayers }
    return { poster: { ...poster, content }, change: { kind: 'layers' as const, label }, tiles: patch.writes }
  }

  async open(artworkId: string, versionId?: string): Promise<PosterDocument> {
    posterId.parse(artworkId)
    if (versionId !== undefined) posterId.parse(versionId)
    const existing = this.database.getPoster(artworkId)
    if (existing) return describe(existing, this.getEditorHistory(artworkId))
    const source = this.source(artworkId, versionId)
    const poster = { artworkId, sourceVersionId: source.versionId, revision: 1, content: initialContent, history: [] }
    await this.database.savePoster(poster, 0)
    return describe(poster, this.getEditorHistory(artworkId))
  }

  get(artworkId: string) { return describe(this.requirePoster(artworkId), this.getEditorHistory(artworkId)) }

  getEditorHistory(artworkId: string) {
    return this.database.getEditorHistory(posterId.parse(artworkId))
  }

  async navigateEditorHistory(artworkId: string, revision: number, cursor: number) {
    const { history, poster, applied } = await this.database.navigateEditorHistory(posterId.parse(artworkId), revision, cursor)
    if (applied) this.publish?.({ type: 'artwork_version_applied', viaHistory: true, result: applied })
    if (poster) this.onChange(describe(poster, history))
    this.publish?.({ type: 'editor_history_changed', history, reason: 'navigate' })
    return history
  }

  async edit(input: unknown) {
    const { poster, change } = await this.prepareEdit(input)
    return this.commit(poster, change)
  }

  // Candidates run the exact same validation, image decoding and layout as a
  // committed edit. Preparing one must not emit an event or touch history.
  async prepareEdit(input: unknown, baseline?: PosterContent) {
    const { artworkId, revision, operations } = posterEdit.parse(input)
    const poster = this.requirePoster(artworkId, revision)
    if (baseline) poster.content = baseline
    let content = structuredClone(poster.content)
    let validateMask = false
    for (const operation of operations) {
      switch (operation.op) {
        case 'set_size':
        case 'set_canvas_size':
          if (operation.width * operation.height > posterMaxPixels) throw new Error('海报不能超过 840 万像素')
          content = operation.op === 'set_size'
            ? resizePoster(content, operation.width, operation.height)
            : shiftPosterCanvas(content, operation.width, operation.height, operation.anchor)
          break
        case 'set_background': {
          const background = operation.background
          const previous = content.background
          if (background.type === 'image' && previous.type === 'image' && background.artworkId === previous.artworkId &&
            background.versionId === previous.versionId) {
            this.layerBytes(artworkId, previous)
            break
          }
          content.background = background.type === 'image'
            ? { ...background, versionId: this.source(background.artworkId, background.versionId).versionId }
            : background
          if (content.background.type !== 'image' || previous.type !== 'image' ||
            content.background.artworkId !== previous.artworkId || content.background.versionId !== previous.versionId) {
            clearLayerMask(content, 'background')
            clearLayerPixels(content, 'background')
            delete content.backgroundFrame
          }
          break
        }
        case 'set_mask':
          content.mask = operation.mask
          clearLayerMask(content, 'subject')
          delete content.subjectMaskAnchor
          validateMask = true
          break
        case 'set_layer_mask': {
          const { layerId, base } = operation
          const reference = this.layerReference(poster, content, layerId)
          if (base) {
            this.layerBytes(artworkId, reference)
            content.layerMasks ??= {}
            content.layerMasks[layerId] = { base, strokes: [] }
          } else {
            clearLayerMask(content, layerId)
            if (layerId === 'subject' && content.mask.type !== 'none') {
              content.subjectMaskAnchor = content.mask
              content.mask = { type: 'none' }
            }
          }
          break
        }
        case 'paint_layer_mask': {
          const { layerId, stroke } = operation
          const reference = this.layerReference(poster, content, layerId)
          const layerMask = existingLayerMask(content, layerId) ?? revealedMask
          if (layerMask.strokes.length >= posterMaskStrokeLimit) {
            throw new Error(`每层蒙版最多支持 ${posterMaskStrokeLimit} 笔，请撤销或重建蒙版`)
          }
          this.layerBytes(artworkId, reference)
          content.layerMasks ??= {}
          content.layerMasks[layerId] = { ...layerMask, strokes: [...layerMask.strokes, stroke] }
          break
        }
        case 'set_subject': content.subject = { ...content.subject, ...operation.subject }; break
        case 'set_shadow': content.shadow = { ...content.shadow, ...operation.shadow }; break
        case 'upsert_text': {
          const index = content.textLayers.findIndex(layer => layer.id === operation.layer.id)
          if (index >= 0) content.textLayers[index] = operation.layer
          else {
            if (content.textLayers.length >= maxPosterTextLayers) throw new Error(`每张海报最多支持 ${maxPosterTextLayers} 个文字图层`)
            content.textLayers.push(operation.layer)
            content.layerOrder.push(`text:${operation.layer.id}`)
          }
          break
        }
        case 'remove_text':
          content.textLayers = content.textLayers.filter(layer => layer.id !== operation.layerId)
          content.layerOrder = content.layerOrder.filter(id => id !== `text:${operation.layerId}`)
          break
        case 'add_image': await this.addImageLayer(content, operation); break
        case 'set_image':
          content.imageLayers = setImageLayer(content.imageLayers, operation.layerId, operation.layer)
          break
        case 'remove_image':
          content.imageLayers = content.imageLayers.filter(layer => layer.id !== operation.layerId)
          content.layerOrder = content.layerOrder.filter(id => id !== `image:${operation.layerId}`)
          clearLayerMask(content, `image:${operation.layerId}`)
          clearLayerPixels(content, `image:${operation.layerId}`)
          break
        case 'reorder_layers': {
          const order = new Set(operation.order)
          if (operation.order.length !== content.layerOrder.length || content.layerOrder.some(id => !order.has(id))) {
            throw new Error('图层排序必须包含每个现有图层，且每层只出现一次')
          }
          content.layerOrder = operation.order
          break
        }
      }
    }
    if (validateMask && content.mask.type !== 'none') await this.getPreparedSubject(poster, content.mask)
    return { poster: { ...poster, content }, change: describePosterEdit(operations, poster.content) }
  }

  publishCurrent(id: string) {
    const history = this.getEditorHistory(id)
    this.onChange(describe(this.requirePoster(id, history.revision), history))
    this.publish?.({ type: 'editor_history_changed', history, reason: 'edit' })
  }

  async undo(artworkId: string, revision: number) {
    this.requirePoster(artworkId, revision)
    const history = this.getEditorHistory(artworkId)
    if (history.cursor === 0) throw new Error('当前没有可以撤销的修改')
    await this.navigateEditorHistory(artworkId, history.revision, history.cursor - 1)
    return this.get(artworkId)
  }

  private async commit(poster: StoredPoster, change: EditorPosterHistoryEdit, pixelTiles?: PosterPixelTileWrite[]) {
    const updated = { ...poster, revision: poster.revision + 1 }
    await this.database.savePoster(updated, poster.revision, change, pixelTiles)
    const history = this.getEditorHistory(poster.artworkId)
    const result = describe(updated, history)
    this.onChange(result)
    this.publish?.({ type: 'editor_history_changed', history, reason: 'edit' })
    return result
  }

  async previewSource(artworkId: string, versionId?: string) {
    return sourceThumbnail(this.source(posterId.parse(artworkId), versionId).bytes)
  }

  async previewSubjectSource(artworkId: string) {
    const poster = this.requirePoster(artworkId)
    const source = this.subjectBytes(poster)
    const layer = poster.content.pixelLayers?.subject
    if (!layer) return sourceThumbnail(source)
    const tiles = this.database.getPosterPixelTiles(artworkId, Object.values(layer.tiles))
    return sourceThumbnail(await composeStoredPixels(source, layer, tiles))
  }

  async previewLayerMask(artworkId: string, layerId: unknown, revision: number): Promise<PosterLayerMaskPreview> {
    const input = posterMaskPreviewInput.parse({ artworkId, layerId, revision })
    const poster = this.requirePoster(input.artworkId, input.revision)
    const reference = this.layerReference(poster, poster.content, input.layerId)
    const bytes = this.layerBytes(artworkId, reference)
    const mask = existingLayerMask(poster.content, input.layerId)
    const layer = poster.content.pixelLayers?.[input.layerId]
    const edited = layer && await composeStoredPixels(bytes, layer, this.database.getPosterPixelTiles(artworkId, Object.values(layer.tiles)))
    const { sourceBytes, maskBytes, width, height } = await renderLayerMaskPreview(bytes, mask, input.layerId === 'subject', edited)
    return { source: pngDataUrl(sourceBytes), mask: pngDataUrl(maskBytes), width, height, revision: poster.revision }
  }

  private async prepareRender(poster: StoredPoster, options: PosterOutput, preview: boolean, transform?: PosterTransformPreview, maxSide = previewMaxSide) {
    const { artworkId } = poster
    let content = poster.content
    if (transform) {
      const { layerId, box, rotation, stretch } = transform
      const settings = rotation === undefined ? box : { ...box, rotation }
      content = layerId === 'subject'
        ? { ...content, subject: { ...content.subject, ...settings, stretch: stretch ?? content.subject.stretch } }
        : { ...content, imageLayers: setImageLayer(content.imageLayers, layerId.slice('image:'.length), settings) }
    }
    if (options.size !== 'current') {
      const { width, height } = posterSizes[options.size]
      content = resizePoster(content, width, height)
    }
    const { width, height } = content
    const factor = preview ? Math.min(1, maxSide / Math.max(width, height)) : 1
    const raster = { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) }
    const layer = (id: PosterMaskLayerId, reference: { artworkId: string; versionId?: string; name?: string }) => {
      const pixels = content.pixelLayers?.[id]
      const mask = content.layerMasks?.[id]
      const prepare = async () => {
        const bytes = this.layerBytes(artworkId, reference)
        const source = pixels
          ? await composeStoredPixels(bytes, pixels, this.database.getPosterPixelTiles(artworkId, Object.values(pixels.tiles)))
          : bytes
        return prepareLayer(source, mask, preview)
      }
      // Version IDs and tile IDs are immutable. Only the mask or pixel content
      // can change this raster. Unpinned legacy backgrounds follow the current
      // artwork, and exports must reread and validate the full source.
      if (!preview || !reference.versionId) return prepare()
      const key = previewKey(artworkId, reference.artworkId, reference.versionId, mask, pixels)
      return this.previewCache.get(key, prepare)
    }
    const subjectMask = content.layerMasks?.subject ?? (content.subjectMaskAnchor ? revealedMask : undefined)
    const subject = content.subject.visible && (preview || content.subject.opacity)
      ? await this.getPreparedSubject(poster, content.subjectMaskAnchor ?? content.mask, subjectMask,
        content.pixelLayers?.subject).catch(error => {
        if (content.subject.opacity) throw error
        return undefined
      })
      : undefined
    const background = content.background.type === 'image' ? await layer('background', content.background) : undefined
    if (!preview) {
      // The renderer skips fully transparent layers, but exports still check
      // for missing files on all visible layers.
      for (const item of content.imageLayers) if (item.visible && !item.opacity) this.layerBytes(artworkId, item)
    }
    const image = (item: PosterImageLayer) => layer(`image:${item.id}`, item)
    return { content, raster, sources: { subject, background, image } }
  }

  async transformPlanes(artworkId: string, size: PosterOutput['size'], target: unknown): Promise<PosterTransformPlanes> {
    const { layerId, revision } = transformTarget.parse(target)
    const poster = this.requirePoster(artworkId, revision)
    const options = posterOutput.parse({ size })
    const key = planeKey(poster, options.size, layerId)
    if (key && key === this.lastPlanes?.key) return { ...this.lastPlanes.value, revision }
    const { content, raster, sources } = await this.prepareRender(poster, options, true)
    const { layer, under, over, sourceBox } = await renderTransformPlanes(content, sources, raster, layerId)
    this.requirePoster(artworkId, revision)
    const value = { revision, sourceBox, layer: pngDataUrl(layer), under: pngDataUrl(under), over: over && pngDataUrl(over) }
    if (key) this.lastPlanes = { key, value }
    return value
  }

  private async render(artworkId: string, options: PosterOutput, preview = false, transform?: PosterTransformPreview) {
    const poster = this.requirePoster(artworkId, transform?.revision)
    const { content, raster, sources } = await this.prepareRender(poster, options, preview, transform)
    const { width, height } = content
    const { canvas, imageBounds } = await renderPoster(content, sources, options.format === 'jpeg', raster)
    const bytes = preview ? await encodePreviewPng(canvas) : options.format === 'jpeg' ? await canvas.encode('jpeg', 94) : await canvas.encode('png')
    const sx = poster.content.width / width
    const sy = poster.content.height / height
    const documentBounds = options.size === 'current' ? imageBounds : Object.fromEntries(
      Object.entries(imageBounds).map(([id, box]) => [id, { x: box.x * sx, y: box.y * sy, width: box.width * sx, height: box.height * sy }])
    )
    return { bytes, width, height, imageBounds: documentBounds, revision: poster.revision }
  }

  async preview(artworkId: string, size: PosterOutput['size'] = 'current', transform?: unknown): Promise<PosterImage> {
    const { bytes, ...metadata } = await this.render(artworkId, posterOutput.parse({ size }), true, posterTransformPreview.optional().parse(transform))
    return { ...metadata, src: pngDataUrl(bytes) }
  }

  async previewContent(id: string, revision: number, content: PosterContent): Promise<PosterImage> {
    const poster = { ...this.requirePoster(id, revision), content }
    const { raster, sources } = await this.prepareRender(poster, { size: 'current', format: 'png' }, true)
    const { canvas, imageBounds } = await renderPoster(content, sources, false, raster)
    const src = pngDataUrl(await encodePreviewPng(canvas))
    this.requirePoster(id, revision)
    return { src, imageBounds, width: content.width, height: content.height, revision }
  }

  async thumbnail(id: string, revision: number) {
    const poster = this.requirePoster(id, revision)
    const { content, raster, sources } = await this.prepareRender(poster, { size: 'current', format: 'png' }, true, undefined, 320)
    const { canvas } = await renderPoster(content, sources, false, raster)
    const bytes = await encodePreviewPng(canvas)
    this.requirePoster(id, revision)
    return pngDataUrl(bytes)
  }

  async export(artworkId: string, options: PosterOutput, name = '海报', beforeWrite?: () => void) {
    const validated = posterOutput.parse(options)
    const { bytes, width, height, revision } = await this.render(artworkId, validated)
    const safeName = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim().slice(0, 70).replace(/^[.\s]+|[.\s]+$/g, '') || '海报'
    const extension = validated.format === 'jpeg' ? 'jpg' : 'png'
    await mkdir(this.exportDirectory, { recursive: true })
    const path = join(this.exportDirectory, `${safeName}-${randomUUID().slice(0, 8)}.${extension}`)
    beforeWrite?.()
    await writeFile(path, bytes, { flag: 'wx' })
    return { width, height, revision, path }
  }
}
